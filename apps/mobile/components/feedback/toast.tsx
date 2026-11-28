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
import { AccessibilityInfo, Animated, Easing, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text, type IoniconName } from '@/components/ui';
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

/** Long enough to read two short lines, short enough not to sit on the header. */
export const TOAST_DURATION_MS = 3000;

/** How far the toast travels as it arrives. Small: it settles, it does not fly. */
const ENTER_OFFSET = -12;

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
  const spec = TONE[toast.tone];

  // Created once per toast; see the note in `offline-banner.tsx` on why this is
  // state rather than a ref.
  const [progress] = useState(() => new Animated.Value(0));

  const spoken =
    toast.description === undefined ? toast.message : `${toast.message}. ${toast.description}`;

  useEffect(() => {
    // Announced rather than marked as a live region: the toast is new content
    // that appears, and an announcement is read once on every platform.
    AccessibilityInfo.announceForAccessibility(spoken);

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
    // user is about to tap next.
    <View
      style={{
        position: 'absolute',
        top: insets.top + 8,
        left: 0,
        right: 0,
        pointerEvents: 'box-none',
      }}
      className="px-gutter"
    >
      <Animated.View style={{ opacity: progress, transform: [{ translateY }] }}>
        <Pressable
          onPress={onDismiss}
          accessibilityRole="button"
          accessibilityLabel={spoken}
          accessibilityHint="Dismisses this message"
          className={cn(
            'min-h-touch-min flex-row items-center gap-3 rounded-xl border border-border bg-surface px-4 py-3 shadow-md',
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
