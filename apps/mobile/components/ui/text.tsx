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
  /** Ink for text sitting on a solid `destructive` fill. */
  | 'onDestructive';

export type TextWeight = 'regular' | 'medium' | 'semibold' | 'bold';

const VARIANT_SIZE: Record<TextVariant, string> = {
  display: 'text-display',
  title: 'text-title',
  heading: 'text-heading',
  // The ramp has no separate subheading step — it is body size carried by weight.
  subheading: 'text-body',
  body: 'text-body',
  bodySm: 'text-body-sm',
  label: 'text-label',
  caption: 'text-caption',
};

const VARIANT_WEIGHT: Record<TextVariant, TextWeight> = {
  display: 'bold',
  title: 'bold',
  heading: 'semibold',
  subheading: 'semibold',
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
  onDestructive: 'text-destructive-foreground',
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
