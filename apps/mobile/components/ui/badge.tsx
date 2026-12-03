import Ionicons from '@expo/vector-icons/Ionicons';
import { View } from 'react-native';

import type { ColorToken } from '@/constants/colors';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import type { IoniconName } from './button';
import { Text, type TextTone, type TextVariant } from './text';

export type BadgeTone = 'neutral' | 'primary' | 'info' | 'success' | 'warning' | 'destructive';
export type BadgeSize = 'sm' | 'md';

type ToneSpec = { container: string; text: TextTone; ink: ColorToken };

const TONE: Record<BadgeTone, ToneSpec> = {
  neutral: { container: 'bg-surface-secondary', text: 'muted', ink: 'muted' },
  primary: { container: 'bg-primary-subtle', text: 'primary', ink: 'primary' },
  info: { container: 'bg-info-subtle', text: 'info', ink: 'info' },
  success: { container: 'bg-success-subtle', text: 'success', ink: 'success' },
  warning: { container: 'bg-warning-subtle', text: 'warning', ink: 'warning' },
  destructive: { container: 'bg-destructive-subtle', text: 'destructive', ink: 'destructive' },
};

type SizeSpec = { container: string; label: TextVariant; icon: number };

const SIZE: Record<BadgeSize, SizeSpec> = {
  sm: { container: 'px-2 py-0.5 gap-1', label: 'caption', icon: 12 },
  md: { container: 'px-2.5 py-1 gap-1.5', label: 'label', icon: 14 },
};

export interface BadgeProps {
  label: string;
  tone?: BadgeTone;
  size?: BadgeSize;
  icon?: IoniconName;
  className?: string;
}

export function Badge({ label, tone = 'neutral', size = 'sm', icon, className }: BadgeProps) {
  const colors = useThemeColors();
  const spec = TONE[tone];
  const dimensions = SIZE[size];

  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={label}
      // `self-start` keeps the pill hugging its label inside stretching parents.
      className={cn(
        'flex-row items-center self-start rounded-full',
        dimensions.container,
        spec.container,
        className,
      )}
    >
      {icon ? <Ionicons name={icon} size={dimensions.icon} color={colors[spec.ink]} /> : null}
      <Text variant={dimensions.label} weight="medium" tone={spec.text} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}
