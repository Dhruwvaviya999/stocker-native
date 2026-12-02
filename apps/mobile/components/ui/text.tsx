import { Text as RNText, type TextProps as RNTextProps } from 'react-native';

import { cn } from '@/lib/cn';

export type TextVariant =
  'display' | 'title' | 'heading' | 'subheading' | 'body' | 'bodySm' | 'label' | 'caption';

export type TextTone =
  | 'default'
  | 'muted'
  | 'subtle'
  | 'primary'
  | 'info'
  | 'success'
  | 'warning'
  | 'destructive'
  /** Ink for text sitting on a solid `primary` fill. */
  | 'inverse'
  /** Ink for text sitting on the tonal `primary-subtle` fill (FAB, selected chips and segments). */
  | 'onPrimarySubtle'
  /** Ink for text sitting on a solid `destructive` fill. */
  | 'onDestructive'
  /** Ink for text sitting on the `inverse-surface` (the snackbar). */
  | 'onInverseSurface';

export type TextWeight = 'regular' | 'medium' | 'semibold' | 'bold';

const VARIANT_SIZE: Record<TextVariant, string> = {
  display: 'text-display',
  title: 'text-title',
  heading: 'text-heading',
  subheading: 'text-subheading',
  body: 'text-body',
  bodySm: 'text-body-sm',
  label: 'text-label',
  caption: 'text-caption',
};

const VARIANT_WEIGHT: Record<TextVariant, TextWeight> = {
  // Material 3 weights: regular for headlines and titles, medium for the
  // smaller titles and labels. Emphasis beyond that is a deliberate `weight`.
  display: 'regular',
  title: 'regular',
  heading: 'medium',
  subheading: 'medium',
  body: 'regular',
  bodySm: 'regular',
  label: 'medium',
  caption: 'regular',
};

const WEIGHT: Record<TextWeight, string> = {
  regular: 'font-normal',
  medium: 'font-medium',
  semibold: 'font-semibold',
  bold: 'font-bold',
};

const TONE: Record<TextTone, string> = {
  default: 'text-foreground',
  muted: 'text-muted',
  subtle: 'text-subtle',
  primary: 'text-primary',
  info: 'text-info',
  success: 'text-success',
  warning: 'text-warning',
  destructive: 'text-destructive',
  inverse: 'text-primary-foreground',
  onPrimarySubtle: 'text-primary-subtle-foreground',
  onDestructive: 'text-destructive-foreground',
  onInverseSurface: 'text-inverse-foreground',
};

export interface TextProps extends Omit<RNTextProps, 'style'> {
  variant?: TextVariant;
  tone?: TextTone;
  /** Overrides the variant's default weight. */
  weight?: TextWeight;
  className?: string;
}

export function Text({
  variant = 'body',
  tone = 'default',
  weight,
  className,
  ...rest
}: TextProps) {
  return (
    <RNText
      className={cn(
        VARIANT_SIZE[variant],
        WEIGHT[weight ?? VARIANT_WEIGHT[variant]],
        TONE[tone],
        className,
      )}
      {...rest}
    />
  );
}
