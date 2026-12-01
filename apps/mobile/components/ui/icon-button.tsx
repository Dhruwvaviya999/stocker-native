import Ionicons from '@expo/vector-icons/Ionicons';
import { ActivityIndicator } from 'react-native';

import type { ColorToken } from '@/constants/colors';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import type { IoniconName } from './button';
import { Pressable } from './pressable';

export type IconButtonVariant = 'ghost' | 'outline' | 'solid' | 'destructive';
export type IconButtonSize = 'xs' | 'sm' | 'md' | 'lg';

type VariantSpec = { container: string; ink: ColorToken };

const VARIANT: Record<IconButtonVariant, VariantSpec> = {
  ghost: { container: 'bg-transparent active:bg-surface-secondary', ink: 'foreground' },
  outline: {
    container: 'border border-border-strong bg-transparent active:bg-surface-secondary',
    ink: 'foreground',
  },
  solid: { container: 'bg-primary active:bg-primary-pressed', ink: 'primaryForeground' },
  // Destructive icon buttons stay transparent — the red ink alone carries the warning,
  // so a row of them never turns into a wall of colour.
  destructive: { container: 'bg-transparent active:bg-destructive-subtle', ink: 'destructive' },
};

type SizeSpec = { container: string; icon: number; hitSlop: number };

const SIZE: Record<IconButtonSize, SizeSpec> = {
  // For dense rows. 28px box + 8px slop on every edge reaches the 44px minimum
  // touch target; px, not rem, so it is exact on native too. Two side by side or
  // stacked need 16px between them (both slops), or their touch areas overlap,
  // and 8px of padding in their parent, so the slop stays inside it. hitSlop is
  // native-only (react-native-web ignores it), so on web the target is the drawn
  // 28px: the same limit sm and chips have there.
  xs: { container: 'h-[28px] w-[28px] rounded-full', icon: 18, hitSlop: 8 },
  // 36px box + 4px slop on every edge reaches the 44px minimum touch target.
  // Every size is px: a rem class (h-9) is 14/16 of that on native, under 44.
  sm: { container: 'h-[36px] w-[36px] rounded-full', icon: 18, hitSlop: 4 },
  md: { container: 'h-[44px] w-[44px] rounded-full', icon: 20, hitSlop: 0 },
  lg: { container: 'h-[52px] w-[52px] rounded-full', icon: 22, hitSlop: 0 },
};

export interface IconButtonProps {
  icon: IoniconName;
  accessibilityLabel: string;
  variant?: IconButtonVariant;
  size?: IconButtonSize;
  loading?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  className?: string;
}

export function IconButton({
  icon,
  accessibilityLabel,
  variant = 'ghost',
  size = 'md',
  loading = false,
  disabled = false,
  onPress,
  className,
}: IconButtonProps) {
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
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: blocked, busy: loading }}
      className={cn(
        'items-center justify-center',
        dimensions.container,
        spec.container,
        disabled && 'opacity-50',
        className,
      )}
    >
      {loading ? (
        <ActivityIndicator size="small" color={ink} />
      ) : (
        <Ionicons name={icon} size={dimensions.icon} color={ink} />
      )}
    </Pressable>
  );
}
