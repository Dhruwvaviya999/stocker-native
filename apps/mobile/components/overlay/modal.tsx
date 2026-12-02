import { useEffect, useId, useState, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Platform,
  Modal as RNModal,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { IconButton, Pressable, SurfaceProvider, Text } from '@/components/ui';
import { duration, GUTTER } from '@/constants/theme';
import { cn } from '@/lib/cn';

import { useKeyboardHeight } from './keyboard';
import { useModalLayer, useOverlayHost } from './overlay-host';

/** The tallest a dialog grows, as a share of the window, with the keyboard down. */
const MAX_HEIGHT_RATIO = 0.8;

export interface ModalProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  footer?: ReactNode;
  dismissOnBackdropPress?: boolean;
}

/**
 * Centred dialog. Foundation only — no imperative API, no stacking manager.
 *
 * Drawn by `OverlayHost`, in the app's own window, so it shares the room the
 * app makes for the keyboard (`KeyboardRoom`): it centres itself in the space
 * above the keyboard and scrolls inside, keeping the field being typed in in
 * view. The Android back
 * button (Escape on web) closes it, and the screens below are hidden from
 * screen readers while it is open. Outside a host (a component rendered on its
 * own) it falls back to a native modal.
 *
 * The scrim is an absolutely positioned sibling of the panel rather than its
 * parent, so a press inside the panel can never bubble out and dismiss it.
 */
export function Modal({
  visible,
  onClose,
  title,
  children,
  footer,
  dismissOnBackdropPress = true,
}: ModalProps) {
  const host = useOverlayHost();
  const id = useId();

  useModalLayer(visible && host !== null, onClose);

  const layer = visible ? (
    <DialogLayer
      onClose={onClose}
      title={title}
      footer={footer}
      dismissOnBackdropPress={dismissOnBackdropPress}
    >
      {children}
    </DialogLayer>
  ) : null;

  // Redrawn in the host on every render, so the dialog shows what the screen
  // that owns it last rendered.
  useEffect(() => {
    if (host === null) return;
    if (layer === null) host.hide(id);
    else host.show(id, layer);
  });
  useEffect(
    () => () => {
      host?.hide(id);
    },
    [host, id],
  );

  if (host !== null) return null;

  return (
    <RNModal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      // The Android hardware back button must close the dialog even when the
      // backdrop itself is not dismissible.
      onRequestClose={onClose}
    >
      {layer}
    </RNModal>
  );
}

type DialogLayerProps = Omit<ModalProps, 'visible' | 'dismissOnBackdropPress'> & {
  dismissOnBackdropPress: boolean;
};

function DialogLayer({
  onClose,
  title,
  children,
  footer,
  dismissOnBackdropPress,
}: DialogLayerProps) {
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const keyboardHeight = useKeyboardHeight();
  const [opacity] = useState(() => new Animated.Value(0));

  useEffect(() => {
    let cancelled = false;
    // Wrapped: a test double may hand back a bare value rather than a promise.
    void Promise.resolve(AccessibilityInfo.isReduceMotionEnabled()).then((reduceMotion) => {
      if (cancelled) return;
      if (reduceMotion) {
        opacity.setValue(1);
        return;
      }
      Animated.timing(opacity, {
        toValue: 1,
        duration: duration.base,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    });
    return () => {
      cancelled = true;
    };
  }, [opacity]);

  // The space the dialog centres in: between the status bar and the keyboard
  // (or the bottom inset), less a gutter at either end. On Android the app has
  // already shrunk to the space above the keyboard (`KeyboardRoom`).
  const keyboard = Platform.OS === 'ios' ? keyboardHeight : 0;
  const bottom = Math.max(insets.bottom, keyboard);
  const maxHeight = Math.min(
    windowHeight * MAX_HEIGHT_RATIO,
    windowHeight - insets.top - bottom - GUTTER * 2,
  );

  return (
    <Animated.View
      style={[
        StyleSheet.absoluteFill,
        {
          alignItems: 'center',
          justifyContent: 'center',
          paddingHorizontal: GUTTER,
          paddingTop: insets.top,
          paddingBottom: bottom,
          opacity,
        },
      ]}
    >
      {dismissOnBackdropPress ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          // A scrim dismisses rather than acts, so it gets no ripple.
          ripple="none"
          className="absolute inset-0 bg-scrim/40 active:bg-scrim/50"
        />
      ) : (
        <View
          className="absolute inset-0 bg-scrim/40"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        />
      )}

      <View
        accessibilityViewIsModal
        style={{ maxHeight }}
        className="w-full max-w-[440px] overflow-hidden rounded-xl bg-surface"
      >
        <SurfaceProvider value="surface">
          {title ? (
            <View className="flex-row items-center justify-between gap-3 px-gutter-lg pb-3 pt-gutter-lg">
              <Text variant="title" className="flex-1">
                {title}
              </Text>
              <IconButton
                icon="close"
                accessibilityLabel="Close"
                variant="ghost"
                size="sm"
                onPress={onClose}
              />
            </View>
          ) : null}

          <ScrollView
            className="shrink"
            keyboardShouldPersistTaps="handled"
            alwaysBounceVertical={false}
            showsVerticalScrollIndicator={false}
          >
            <View className={cn('px-gutter-lg pb-gutter-lg', title ? undefined : 'pt-gutter-lg')}>
              {children}
            </View>
          </ScrollView>

          {/* M3 dialog: actions sit under the content with no divider. */}
          {footer ? <View className="px-gutter-lg pb-gutter-lg pt-2">{footer}</View> : null}
        </SurfaceProvider>
      </View>
    </Animated.View>
  );
}
