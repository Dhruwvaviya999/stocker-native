import Ionicons from '@expo/vector-icons/Ionicons';
import { View } from 'react-native';

import { Button, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

type IoniconName = keyof typeof Ionicons.glyphMap;

export interface EmptyStateProps {
  icon?: IoniconName;
  title: string;
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
}

/**
 * An empty list or screen: an icon, one heading and, when there is something to
 * do about it, one action. No explanatory sentence under the heading — the
 * heading says it.
 */
export function EmptyState({ icon, title, actionLabel, onAction, className }: EmptyStateProps) {
  const colors = useThemeColors();

  return (
    <View className={cn('flex-1 items-center justify-center px-gutter py-12', className)}>
      {icon ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          className="mb-4 h-14 w-14 items-center justify-center rounded-full bg-surface-secondary"
        >
          {/* Ionicons has no NativeWind interop, so the colour comes from the palette. */}
          <Ionicons name={icon} size={26} color={colors.subtle} />
        </View>
      ) : null}

      <Text variant="heading" className="text-center">
        {title}
      </Text>

      {actionLabel && onAction ? (
        <Button
          label={actionLabel}
          variant="primary"
          size="md"
          onPress={onAction}
          className="mt-6"
        />
      ) : null}
    </View>
  );
}
