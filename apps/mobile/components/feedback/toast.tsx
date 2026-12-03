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
  Keyboard,
  Platform,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Pressable, SnackbarClearanceContext, Text } from '@/components/ui';
import { duration } from '@/constants/theme';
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

/** M3's shortest snackbar duration: long enough to read two short lines. */
export const TOAST_DURATION_MS = 4000;

/** Space between the snackbar and the bottom of the screen (above the inset). */
export const SNACKBAR_MARGIN = 16;

/** Air left between a lifted FAB and the snackbar under it. */
const FAB_GAP = 8;

/** The widest a snackbar grows on a tablet or a browser window, per M3. */
const SNACKBAR_MAX_WIDTH = 560;

/** How far the snackbar rises as it arrives. Small: it settles, it does not fly. */
const ENTER_OFFSET = 12;

const styles = StyleSheet.create({
  /**
   * The full-width band the card sits in. `box-none` lets a touch beside the
   * card through to the screen; only the card itself is a target. Only
   * `bottom`, which depends on the inset and the keyboard, is passed inline.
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

const noop = (): void => undefined;

/**
 * What `useToast()` returns with no provider above it: a set of functions that
 * do nothing. A screen rendered on its own — in a spec, in the component
 * gallery — must not crash because nobody is listening for its confirmation.
 */
const NOOP_TOAST: ToastApi = { show: noop, success: noop, error: noop, info: noop, dismiss: noop };

const ToastContext = createContext<ToastApi>(NOOP_TOAST);

const SnackbarOffsetContext = createContext<(offset: number) => void>(noop);

/**
 * For a navigator that draws a bar along the bottom (the tab layout): returns
 * a setter for that bar's height above the safe area, so the snackbar sits
 * above the bar rather than over it. Set it while the bar is on screen and put
 * it back to 0 when it is not.
 */
export function useSetSnackbarOffset(): (offset: number) => void {
  return useContext(SnackbarOffsetContext);
}

/**
 * A short confirmation that something the user asked for has happened.
 *
 * FOR OUTCOMES THAT WOULD OTHERWISE BE SILENT: a save that navigates away, a
 * status change on a detail screen. Flows that already end on a result screen
 * (stock operations, receipts, returns) do not toast as well — one
 * confirmation is a confirmation, two is noise.
 *
 * NOT FOR FORM ERRORS. Those stay inline beside the field, where they can be
 * fixed; a message that disappears after four seconds is the wrong place for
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
  const [height, setHeight] = useState(0);
  const [offset, setOffset] = useState(0);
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
      <SnackbarOffsetContext.Provider value={setOffset}>
        <View className="flex-1">
          <SnackbarClearanceContext.Provider
            value={toast !== null && height > 0 ? height + FAB_GAP : 0}
          >
            {children}
          </SnackbarClearanceContext.Provider>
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
          {toast === null ? null : (
            <ToastView
              key={toast.id}
              toast={toast}
              offset={offset}
              onDismiss={dismiss}
              onMeasure={setHeight}
            />
          )}
        </View>
      </SnackbarOffsetContext.Provider>
    </ToastContext.Provider>
  );
}

interface ToastViewProps {
  toast: ToastState;
  /** The height of a bar along the bottom of the screen, above the safe area. */
  offset: number;
  onDismiss: () => void;
  /** Reports the snackbar's height, so the FAB can move up out of its way. */
  onMeasure: (height: number) => void;
}

/**
 * The Material 3 snackbar: a 4px-cornered card on the inverse surface (dark in
 * the light theme, light in the dark one), at the bottom of the screen. One or
 * two lines of text, no status icon, and a close glyph. The whole card is the
 * dismiss button, so the target is the card rather than a 24px icon.
 */
function ToastView({ toast, offset, onDismiss, onMeasure }: ToastViewProps) {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();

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
    // Bottom, as M3 places it: above the safe area, above the tab bar on a tab
    // screen (`useSetSnackbarOffset`), and above the keyboard on iOS, which
    // overlays the screen (Android resizes the window for it instead). A FAB
    // on the screen moves up out of the way (`SnackbarClearanceContext`).
    <View
      style={[
        styles.overlay,
        { bottom: Math.max(insets.bottom + offset, keyboard) + SNACKBAR_MARGIN },
      ]}
      className="px-gutter"
    >
      <Animated.View
        onLayout={(event) => {
          onMeasure(event.nativeEvent.layout.height);
        }}
        style={{
          width: '100%',
          maxWidth: SNACKBAR_MAX_WIDTH,
          alignSelf: 'center',
          opacity: progress,
          transform: [{ translateY }],
        }}
      >
        <Pressable
          onPress={onDismiss}
          ripple="inverseForeground"
          accessibilityRole="button"
          accessibilityLabel={spoken}
          accessibilityHint="Dismisses this message"
          // px, not rem: M3's 48 high (one line) and 16 / 12 side padding on
          // native too, where rem is 14px.
          className="min-h-[48px] flex-row items-center gap-[12px] rounded-xs bg-inverse-surface py-[14px] pl-[16px] pr-[12px] shadow-md active:opacity-90"
        >
          <View className="flex-1">
            <Text
              variant="bodySm"
              tone="onInverseSurface"
              numberOfLines={toast.description === undefined ? 2 : 1}
            >
              {toast.message}
            </Text>
            {toast.description === undefined ? null : (
              <Text variant="bodySm" tone="onInverseSurface" numberOfLines={1}>
                {toast.description}
              </Text>
            )}
          </View>
          <Ionicons name="close" size={24} color={colors.inverseForeground} />
        </Pressable>
      </Animated.View>
    </View>
  );
}

/**
 * The height of the on-screen keyboard on iOS, where it overlays the window;
 * 0 elsewhere. Android resizes the window for the keyboard (the same
 * assumption `Screen`'s KeyboardAvoidingView makes), so there the snackbar is
 * already above it.
 */
function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);

  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const shown = Keyboard.addListener('keyboardWillShow', (event) => {
      setHeight(event.endCoordinates.height);
    });
    const hidden = Keyboard.addListener('keyboardWillHide', () => {
      setHeight(0);
    });
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);

  return height;
}
