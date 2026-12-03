import { View, type ViewProps } from 'react-native';

import { cn } from '@/lib/cn';

import { Pressable } from './pressable';
import { SurfaceProvider } from './surface';

export type CardVariant = 'elevated' | 'outlined' | 'flat';
export type CardPadding = 'none' | 'sm' | 'md' | 'lg';

type VariantSpec = { container: string; pressed: string };

const VARIANT: Record<CardVariant, VariantSpec> = {
  // `shadow-sm` is one elevation step; the border keeps the edge crisp on Android,
  // where that shadow is nearly invisible.
  elevated: {
    container: 'bg-surface border border-border shadow-sm',
    pressed: 'active:bg-surface-secondary',
  },
  outlined: {
    container: 'bg-surface border border-border',
    pressed: 'active:bg-surface-secondary',
  },
  flat: { container: 'bg-surface-secondary', pressed: 'active:opacity-70' },
};

const PADDING: Record<CardPadding, string> = {
  none: '',
  sm: 'p-3',
  md: 'p-gutter',
  lg: 'p-gutter-lg',
};

export interface CardProps extends Omit<ViewProps, 'style'> {
  variant?: CardVariant;
  padding?: CardPadding;
  /** Supplying this turns the card into a button. */
  onPress?: () => void;
  className?: string;
}

export function Card({
  variant = 'outlined',
  padding = 'md',
  onPress,
  className,
  children,
  ...rest
}: CardProps) {
  const spec = VARIANT[variant];
  // Deliberately no `overflow-hidden`: on iOS it clips the elevated variant's shadow.
  // Cards that need to clip full-bleed children can pass it through `className`.
  const base = cn('rounded-md', spec.container, PADDING[padding]);
  // What the content sits on, for the outlined fields inside to cut their notch in.
  const content = (
    <SurfaceProvider value={variant === 'flat' ? 'surfaceSecondary' : 'surface'}>
      {children}
    </SurfaceProvider>
  );

  if (onPress) {
    return (
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        className={cn(base, spec.pressed, className)}
        {...rest}
      >
        {content}
      </Pressable>
    );
  }

  return (
    <View className={cn(base, className)} {...rest}>
      {content}
    </View>
  );
}
