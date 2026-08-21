import Ionicons from '@expo/vector-icons/Ionicons';
import { View } from 'react-native';

import { Button, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

export interface ErrorStateProps {
  title?: string;
  description?: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}

export function ErrorState({
  title = 'Something went wrong',
  description = "We couldn't load this right now. Please try again.",
  onRetry,
  retryLabel = 'Try again',
  className,
}: ErrorStateProps) {
  const colors = useThemeColors();

  return (
    <View
      accessibilityRole="alert"
      className={cn('flex-1 items-center justify-center px-gutter py-12', className)}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className="mb-4 h-14 w-14 items-center justify-center rounded-full bg-destructive-subtle"
      >
        {/* Ionicons has no NativeWind interop, so the colour comes from the palette. */}
        <Ionicons name="alert-circle" size={26} color={colors.destructive} />
      </View>

      <Text variant="heading" className="text-center">
        {title}
      </Text>

      {description ? (
        <Text variant="body" tone="muted" className="mt-2 max-w-[280px] text-center">
          {description}
        </Text>
      ) : null}

      {onRetry ? (
        <Button label={retryLabel} variant="outline" size="md" onPress={onRetry} className="mt-6" />
      ) : null}
    </View>
  );
}
