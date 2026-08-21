import Ionicons from '@expo/vector-icons/Ionicons';
import { View } from 'react-native';

import { Button, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

export interface SuccessStateProps {
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
}

export function SuccessState({
  title,
  description,
  actionLabel,
  onAction,
  className,
}: SuccessStateProps) {
  const colors = useThemeColors();

  return (
    <View
      accessibilityRole="summary"
      className={cn('flex-1 items-center justify-center px-gutter py-12', className)}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className="mb-4 h-14 w-14 items-center justify-center rounded-full bg-success-subtle"
      >
        {/* Ionicons has no NativeWind interop, so the colour comes from the palette. */}
        <Ionicons name="checkmark-circle" size={26} color={colors.success} />
      </View>

      <Text variant="heading" className="text-center">
        {title}
      </Text>

      {description ? (
        <Text variant="body" tone="muted" className="mt-2 max-w-[280px] text-center">
          {description}
        </Text>
      ) : null}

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
