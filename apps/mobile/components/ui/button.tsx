import Ionicons from '@expo/vector-icons/Ionicons';
import { ActivityIndicator, Pressable, View } from 'react-native';

import type { ColorToken } from '@/constants/colors';
import { MIN_TOUCH_TARGET } from '@/constants/theme';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import { Text, type TextTone, type TextVariant } from './text';

export type IoniconName = keyof typeof Ionicons.glyphMap;

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'destructive';
export type ButtonSize = 'sm' | 'md' | 'lg';

type VariantSpec = {
  container: string;
  tone: TextTone;
  /** Palette key for icon / spinner colour — must match what `tone` renders. */
  ink: ColorToken;
};

const VARIANT: Record<ButtonVariant, VariantSpec> = {
  primary: {
    container: 'bg-primary active:bg-primary-pressed',
    tone: 'inverse',
    ink: 'primaryForeground',
  },
  secondary: {
    container: 'bg-surface-secondary active:bg-border',
    tone: 'default',
    ink: 'foreground',
  },
  outline: {
    container: 'border border-border-strong bg-transparent active:bg-surface-secondary',
    tone: 'default',
    ink: 'foreground',
  },
  ghost: {
    container: 'bg-transparent active:bg-primary/10',
    tone: 'primary',
    ink: 'primary',
  },
  // Tinted, not solid. The brand accent is red too, so a solid red "Delete"
  // would be indistinguishable from a solid red "Save" — the difference has to
  // be in the shape of the fill, not only in the label.
  destructive: {
    container: 'border border-destructive/40 bg-destructive-subtle active:bg-destructive/20',
    tone: 'destructive',
    ink: 'destructive',
  },
};

type SizeSpec = {
  container: string;
  gap: string;
  label: TextVariant;
  icon: number;
  /**
   * Extends the touchable area to MIN_TOUCH_TARGET without changing the drawn
   * box, for sizes shorter than 44pt.
   */
  hitSlop?: number;
};

const SIZE: Record<ButtonSize, SizeSpec> = {
  sm: {
    container: 'min-h-[36px] rounded-sm px-3',
    gap: 'gap-1.5',
    label: 'bodySm',
    icon: 16,
    hitSlop: (MIN_TOUCH_TARGET - 36) / 2,
  },
  md: { container: 'min-h-[44px] rounded-md px-4', gap: 'gap-2', label: 'body', icon: 18 },
  lg: { container: 'min-h-[52px] rounded-lg px-5', gap: 'gap-2', label: 'heading', icon: 20 },
};

export interface ButtonProps {
  label: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  leftIcon?: IoniconName;
  rightIcon?: IoniconName;
  onPress?: () => void;
  className?: string;
  /** Defaults to `label`. Set only when the visible label is a short form of a longer name. */
  accessibilityLabel?: string;
  accessibilityHint?: string;
}

export function Button({
  label,
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled = false,
  fullWidth = false,
  leftIcon,
  rightIcon,
  onPress,
  className,
  accessibilityLabel,
  accessibilityHint,
}: ButtonProps) {
  const colors = useThemeColors();
  const spec = VARIANT[variant];
  const dimensions = SIZE[size];
  const ink = colors[spec.ink];
  const blocked = disabled || loading;

  return (
    <Pressable
      onPress={onPress}
      disabled={blocked}
      hitSlop={dimensions.hitSlop}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: blocked, busy: loading }}
      className={cn(
        'flex-row items-center justify-center',
        dimensions.container,
        spec.container,
        fullWidth ? 'w-full' : 'self-start',
        // Loading keeps full opacity — only a genuinely disabled button looks dimmed.
        disabled && 'opacity-50',
        className,
      )}
    >
      {loading ? (
        <View className="absolute inset-0 items-center justify-center">
          <ActivityIndicator size="small" color={ink} />
        </View>
      ) : null}
      {/* Kept mounted while loading so the button never changes width. */}
      <View className={cn('flex-row items-center', dimensions.gap, loading && 'opacity-0')}>
        {leftIcon ? <Ionicons name={leftIcon} size={dimensions.icon} color={ink} /> : null}
        <Text variant={dimensions.label} weight="semibold" tone={spec.tone} numberOfLines={1}>
          {label}
        </Text>
        {rightIcon ? <Ionicons name={rightIcon} size={dimensions.icon} color={ink} /> : null}
      </View>
    </Pressable>
  );
}
