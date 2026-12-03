import Ionicons from '@expo/vector-icons/Ionicons';
import { ActivityIndicator, View } from 'react-native';

import type { ColorToken } from '@/constants/colors';
import { MIN_TOUCH_TARGET } from '@/constants/theme';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import { Pressable } from './pressable';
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

// The Android ripple is drawn in `ink`: M3 state layers use the content colour.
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
  // Tinted, not solid. A destructive action must never out-shout the action
  // the screen exists for, and the difference has to be in the shape of the
  // fill, not only in its hue.
  //
  // Pressed on iOS and web (Android draws its ripple instead), the fill is
  // `destructive` at 15% over whatever the button sits on. That is the strongest
  // default opacity step that keeps the label at AA 4.5:1 in both themes, over
  // the background as well as a card: /20 drops it to 4.25:1 on the light
  // background. `scripts/check-contrast.mjs` reads this class and checks it.
  // On a card that fill is barely darker than the resting tint, so the
  // hairline also turns solid: the press has to be seen.
  destructive: {
    container:
      'border border-destructive/40 bg-destructive-subtle active:border-destructive active:bg-destructive/15',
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
    container: 'min-h-[36px] rounded-full px-3',
    gap: 'gap-1.5',
    label: 'label',
    icon: 16,
    hitSlop: (MIN_TOUCH_TARGET - 36) / 2,
  },
  md: { container: 'min-h-[44px] rounded-full px-4', gap: 'gap-2', label: 'label', icon: 18 },
  lg: { container: 'min-h-[52px] rounded-full px-6', gap: 'gap-2', label: 'heading', icon: 20 },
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
      ripple={spec.ink}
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
        <Text variant={dimensions.label} weight="medium" tone={spec.tone} numberOfLines={1}>
          {label}
        </Text>
        {rightIcon ? <Ionicons name={rightIcon} size={dimensions.icon} color={ink} /> : null}
      </View>
    </Pressable>
  );
}
