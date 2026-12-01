import Ionicons from '@expo/vector-icons/Ionicons';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Pressable, Text, type IoniconName } from '@/components/ui';
import type { ColorToken } from '@/constants/colors';
import { duration } from '@/constants/theme';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

export type ToastTone = 'success' | 'error' | 'info';

export interface ToastOptions {
  message: string;
  description?: string | undefined;
  tone?: ToastTone;
}

export interface ToastApi {
  show: (options: ToastOptions) => void;
  success: (message: string, description?: string) => void;
  error: (message: string, description?: string) => void;
  info: (message: string, description?: string) => void;
  dismiss: () => void;
}

/** Long enough to read two short lines, short enough not to sit over the screen for long. */
export const TOAST_DURATION_MS = 3000;

/**
 * Where the toast's top edge sits, below the top safe-area inset, at the
 * default text size: under the screen header's ROW, so the back chevron and the
 * header's right-hand actions stay tappable while a toast is up. Over them, the
 * first tap on Back only dismissed the toast. Larger text moves the header's
 * controls down, and `toastTopOffset` moves the toast with them.
 *
 * Measured from `Header`. Toasts land on pushed screens, which have the compact
 * header: `py-3` padding around one row, where the 44pt back button and the
 * actions (44pt touch targets) are centred beside a title on a 28pt line. A
 * subtitle adds `mt-0.5` and 20pt per line, up to two. NativeWind inlines rem as
 * 14px on iOS and Android and 16px on web, so at the default text size the back
 * button and actions end at:
 *
 *                          native (rem 14)               web (rem 16)
 *   title only             10.5 + 44          = 54.5     12 + 44      = 56
 *   + subtitle, 1 line     10.5 + 2.875 + 44  = 57.375   12 + 3 + 44  = 59
 *   + subtitle, 2 lines    10.5 + 12.875 + 44 = 67.375   12 + 13 + 44 = 69
 *
 * The large tab header (`pt-2`, a one-line title on a 36pt line and a one-line
 * subtitle) ends its whole row at 7 + 57.75 = 64.75 on native and 8 + 58 = 66
 * on web.
 *
 * 72 clears every one of those on both. What it may cover is the header's
 * hairline, the end of a two-line subtitle or a list's first toolbar row:
 * nothing that is being reached for the moment a confirmation appears, and all
 * of it is back after three seconds or a tap.
 */
export const TOAST_TOP_OFFSET = 72;

/**
 * Where the lowest control of the tallest compact header, the one with a
 * two-line subtitle, ends below the top inset on iOS and Android at font scale
 * `s`. Text lines grow with `s`; the padding, the subtitle's `mt-0.5` and the
 * 44pt back button do not.
 */
function headerControlsEnd(s: number): number {
  // A 28pt title line, `mt-0.5` and two 20pt subtitle lines: 68s + 1.75.
  const text = 28 * s + 1.75 + 2 * 20 * s;
  // 44 for Back and the icon actions. A small labelled Button is its 36pt box,
  // or its 20pt label line once that is taller (past s = 1.8), plus 4pt of
  // slop above and below.
  const control = Math.max(44, Math.max(36, 20 * s) + 8);
  // `py-3`, then the control centred on the text: 67.375 at s = 1.
  return 10.5 + (text + control) / 2;
}

/**
 * `TOAST_TOP_OFFSET` at the system font scale, `useWindowDimensions().fontScale`
 * (1 at the default text size). Nothing in the app caps font scaling, so larger
 * text moves the header's controls down: 34pt for each 1.0 of scale, half of
 * the 68 that a two-line header's text grows by, and 44 from 1.8 on, where a
 * small labelled Button starts to grow too.
 *
 * The toast moves down as far as they do, keeping at least the 4.625pt that 72
 * leaves below them on native at the default size: 89 at Android's 150% text,
 * 108 at its 200%. Never less than 72, since smaller text only moves them up.
 * Web always gets 72: react-native-web reports a font scale of 1.
 */
export function toastTopOffset(fontScale: number): number {
  return TOAST_TOP_OFFSET + Math.max(0, headerControlsEnd(fontScale) - headerControlsEnd(1));
}

/** How far the toast travels as it arrives. Small: it settles, it does not fly. */
const ENTER_OFFSET = -12;

const styles = StyleSheet.create({
  /**
   * The full-width band the card sits in. `box-none` lets a touch beside the
   * card through to the screen; only the card itself is a target. Only `top`,
   * which depends on the inset and the text size, is passed inline.
   *
   * In a StyleSheet ON PURPOSE. react-native-web compiles `pointerEvents` to
   * CSS only for registered styles (`box-none` becomes `pointer-events: none`
   * on the band and `auto` on its children). From an inline style object it is
   * copied through as `pointer-events: box-none`, which is not CSS, so the
   * browser drops it and the band takes every click across its width.
   */
  overlay: { position: 'absolute', left: 0, right: 0, pointerEvents: 'box-none' },
  /**
   * Off-screen rather than hidden. `display: 'none'` would take it out of the
   * accessibility tree, and then nothing would be read; a 1pt clipped box far to
   * the left is read and never seen. Never a touch target either.
   */
  liveRegion: {
    position: 'absolute',
    left: -10000,
    width: 1,
    height: 1,
    overflow: 'hidden',
    pointerEvents: 'none',
  },
});

const TONE: Record<ToastTone, { icon: IoniconName; ink: ColorToken; chip: string }> = {
  success: { icon: 'checkmark-circle', ink: 'success', chip: 'bg-success-subtle' },
  error: { icon: 'alert-circle', ink: 'destructive', chip: 'bg-destructive-subtle' },
  info: { icon: 'information-circle', ink: 'info', chip: 'bg-info-subtle' },
};

const noop = (): void => undefined;

/**
 * What `useToast()` returns with no provider above it: a set of functions that
 * do nothing. A screen rendered on its own — in a spec, in the component
 * gallery — must not crash because nobody is listening for its confirmation.
 */
const NOOP_TOAST: ToastApi = { show: noop, success: noop, error: noop, info: noop, dismiss: noop };

const ToastContext = createContext<ToastApi>(NOOP_TOAST);

/**
 * A short confirmation that something the user asked for has happened.
 *
 * FOR OUTCOMES THAT WOULD OTHERWISE BE SILENT: a save that navigates away, a
 * status change on a detail screen. Flows that already end on a result screen
 * (stock operations, receipts, returns) do not toast as well — one
 * confirmation is a confirmation, two is noise.
 *
 * NOT FOR FORM ERRORS. Those stay inline beside the field, where they can be
 * fixed; a message that disappears after three seconds is the wrong place for
 * something the user still has to act on.
 */
export function useToast(): ToastApi {
  return useContext(ToastContext);
}

interface ToastState {
  id: number;
  message: string;
  description: string | undefined;
  tone: ToastTone;
}

/** What a screen reader says for a toast: the message, then its description. */
function spokenText(toast: ToastState): string {
  return toast.description === undefined ? toast.message : `${toast.message}. ${toast.description}`;
}

/**
 * Reads a toast out once on iOS and Android, through the platform announcer.
 *
 * iOS QUEUES it behind whatever VoiceOver is already saying instead of
 * interrupting, so the focus change that usually follows a save (the next
 * screen being read) does not cut the confirmation off. Android's announcer has
 * no queue option. Web is skipped: react-native-web implements the announcer
 * as a no-op, so there the provider's live region speaks instead.
 */
function announce(spoken: string): void {
  if (Platform.OS === 'web') return;
  if (Platform.OS === 'ios') {
    AccessibilityInfo.announceForAccessibilityWithOptions(spoken, { queue: true });
    return;
  }
  AccessibilityInfo.announceForAccessibility(spoken);
}

export interface ToastProviderProps {
  children: ReactNode;
}

/**
 * Holds ONE toast at a time. A second one replaces the first rather than
 * stacking: the newest outcome is the one the user is waiting to hear about.
 */
export function ToastProvider({ children }: ToastProviderProps) {
  const [toast, setToast] = useState<ToastState | null>(null);
  const nextId = useRef(0);

  const dismiss = useCallback(() => {
    setToast(null);
  }, []);

  const show = useCallback((options: ToastOptions) => {
    nextId.current += 1;
    setToast({
      id: nextId.current,
      message: options.message,
      description: options.description,
      tone: options.tone ?? 'success',
    });
  }, []);

  useEffect(() => {
    if (toast === null) return;
    const timer = setTimeout(dismiss, TOAST_DURATION_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [toast, dismiss]);

  const api = useMemo<ToastApi>(
    () => ({
      show,
      dismiss,
      success: (message, description) => {
        show({ message, description, tone: 'success' });
      },
      error: (message, description) => {
        show({ message, description, tone: 'error' });
      },
      info: (message, description) => {
        show({ message, description, tone: 'info' });
      },
    }),
    [show, dismiss],
  );

  return (
    <ToastContext.Provider value={api}>
      <View className="flex-1">
        {children}
        {/*
          Web only, where the announcer does nothing, so this is what a screen
          reader hears. ALWAYS mounted, and only its text changes: a live region
          inserted together with its text is often not read at all. The text is
          keyed by id, so a replacement with the same words still counts as new.
          Not rendered on iOS or Android, which announce natively and would
          otherwise read every toast twice.
        */}
        {Platform.OS === 'web' ? (
          <View style={styles.liveRegion} role="status" aria-live="polite">
            {toast === null ? null : <Text key={toast.id}>{spokenText(toast)}</Text>}
          </View>
        ) : null}
        {/* Keyed by id so a replacement toast replays its entrance. */}
        {toast === null ? null : <ToastView key={toast.id} toast={toast} onDismiss={dismiss} />}
      </View>
    </ToastContext.Provider>
  );
}

interface ToastViewProps {
  toast: ToastState;
  onDismiss: () => void;
}

function ToastView({ toast, onDismiss }: ToastViewProps) {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const spec = TONE[toast.tone];

  // Created once per toast; see the note in `offline-banner.tsx` on why this is
  // state rather than a ref.
  const [progress] = useState(() => new Animated.Value(0));

  const spoken = spokenText(toast);

  useEffect(() => {
    // Once per toast: this view is keyed by the toast's id, so a replacement is
    // a fresh mount. iOS and Android only; see `announce`.
    announce(spoken);

    let cancelled = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduceMotion) => {
      if (cancelled) return;
      if (reduceMotion) {
        progress.setValue(1);
        return;
      }
      Animated.timing(progress, {
        toValue: 1,
        duration: duration.slow,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    });

    return () => {
      cancelled = true;
    };
  }, [progress, spoken]);

  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [ENTER_OFFSET, 0] });

  return (
    // Top, not bottom: the bottom of the screen belongs to the tab bar and to
    // every form's submit button, and a toast over either hides the thing the
    // user is about to tap next. Below the header row rather than on it, for
    // the same reason: see `TOAST_TOP_OFFSET` and `toastTopOffset`.
    <View
      style={[styles.overlay, { top: insets.top + toastTopOffset(fontScale) }]}
      className="px-gutter"
    >
      <Animated.View style={{ opacity: progress, transform: [{ translateY }] }}>
        <Pressable
          onPress={onDismiss}
          accessibilityRole="button"
          accessibilityLabel={spoken}
          accessibilityHint="Dismisses this message"
          className={cn(
            'min-h-touch-min flex-row items-center gap-3 rounded-xs border border-border bg-surface px-4 py-3 shadow-md',
            'active:bg-surface-secondary',
          )}
        >
          <View className={cn('h-8 w-8 items-center justify-center rounded-full', spec.chip)}>
            <Ionicons name={spec.icon} size={18} color={colors[spec.ink]} />
          </View>
          <View className="flex-1 gap-0.5">
            <Text variant="bodySm" weight="semibold" numberOfLines={2}>
              {toast.message}
            </Text>
            {toast.description === undefined ? null : (
              <Text variant="caption" tone="muted" numberOfLines={2}>
                {toast.description}
              </Text>
            )}
          </View>
          <Ionicons name="close" size={16} color={colors.subtle} />
        </Pressable>
      </Animated.View>
    </View>
  );
}
