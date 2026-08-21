import { ActivityIndicator, View } from 'react-native';

import { Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

export interface LoadingStateProps {
  label?: string;
  size?: 'sm' | 'lg';
  className?: string;
}

export function LoadingState({ label, size = 'lg', className }: LoadingStateProps) {
  const colors = useThemeColors();

  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label ?? 'Loading'}
      className={cn('flex-1 items-center justify-center gap-3 px-gutter py-8', className)}
    >
      <ActivityIndicator size={size === 'sm' ? 'small' : 'large'} color={colors.primary} />
      {label ? (
        <Text variant="bodySm" tone="muted" className="text-center">
          {label}
        </Text>
      ) : null}
    </View>
  );
}
