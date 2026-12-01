import type { ReactNode } from 'react';
import { Modal as RNModal, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Pressable, Text } from '@/components/ui';
import { spacing } from '@/constants/theme';
import { cn } from '@/lib/cn';

export interface BottomSheetProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
}

/**
 * Bottom-anchored sheet. Foundation only — dismissal is backdrop press or the
 * Android back button; snap points and drag-to-close belong to a later phase.
 */
export function BottomSheet({ visible, onClose, title, children }: BottomSheetProps) {
  const insets = useSafeAreaInsets();

  return (
    <RNModal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      // The Android hardware back button must always be able to close the sheet.
      onRequestClose={onClose}
    >
      <View className="flex-1 justify-end">
        {/* Sibling of the panel, so presses inside the sheet never dismiss it. */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          // A scrim dismisses rather than acts, so it gets no ripple.
          ripple="none"
          className="absolute inset-0 bg-scrim/40 active:bg-scrim/50"
        />

        <View
          accessibilityViewIsModal
          className="max-h-[85%] w-full overflow-hidden rounded-t-xl bg-surface pt-3"
          // Keeps the last line of content clear of the home indicator.
          style={{ paddingBottom: insets.bottom + spacing.xl }}
        >
          <View
            className="h-1 w-9 self-center rounded-full bg-border"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          />

          {title ? (
            <Text variant="heading" className="px-gutter-lg pt-4">
              {title}
            </Text>
          ) : null}

          <ScrollView
            className="shrink"
            keyboardShouldPersistTaps="handled"
            alwaysBounceVertical={false}
            showsVerticalScrollIndicator={false}
          >
            <View className={cn('px-gutter-lg', title ? 'pt-3' : 'pt-gutter-lg')}>{children}</View>
          </ScrollView>
        </View>
      </View>
    </RNModal>
  );
}
