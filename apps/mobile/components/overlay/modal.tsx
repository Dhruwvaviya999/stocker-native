import type { ReactNode } from 'react';
import { Modal as RNModal, ScrollView, View } from 'react-native';

import { IconButton, Pressable, SurfaceProvider, Text } from '@/components/ui';
import { cn } from '@/lib/cn';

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
      <View className="flex-1 items-center justify-center px-gutter">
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
          className="max-h-[80%] w-full max-w-[440px] overflow-hidden rounded-xl bg-surface"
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
      </View>
    </RNModal>
  );
}
