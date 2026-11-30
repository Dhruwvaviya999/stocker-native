/**
 * Non-colour design tokens.
 *
 * Everything here has a matching NativeWind class, so screens should normally
 * use classes (`p-4`, `rounded-lg`, `text-body`). These constants exist for
 * layout maths and for native props that take numbers.
 */

/** 4pt base grid. Never hardcode a margin/padding outside this scale. */
export const spacing = {
  none: 0,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  '2xl': 24,
  '3xl': 32,
  '4xl': 40,
  '5xl': 48,
} as const;

/** Horizontal page gutter — every screen uses this for edge alignment. */
export const GUTTER = spacing.lg;

/** Material 3 shape scale — mirrors `borderRadius` in tailwind.config.js. */
export const radius = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 28,
  full: 9999,
} as const;

/**
 * Type ramp. Sizes stay deliberately restrained — an inventory app is read all
 * day, so hierarchy comes from weight and colour more than from size.
 */
export const typography = {
  display: { fontSize: 28, lineHeight: 34, fontWeight: '700' },
  title: { fontSize: 22, lineHeight: 28, fontWeight: '700' },
  heading: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  subheading: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  body: { fontSize: 15, lineHeight: 21, fontWeight: '400' },
  bodySm: { fontSize: 14, lineHeight: 20, fontWeight: '400' },
  label: { fontSize: 13, lineHeight: 16, fontWeight: '500' },
  caption: { fontSize: 12, lineHeight: 16, fontWeight: '400' },
  button: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
} as const;

/**
 * Minimum touch target. WCAG 2.5.5 asks for 44x44; both Apple HIG (44pt) and
 * Material (48dp) agree in the same range.
 */
export const MIN_TOUCH_TARGET = 44;

/** Control heights, sized so every interactive row clears the touch minimum. */
export const controlHeight = {
  sm: 36,
  md: 44,
  lg: 52,
} as const;

/** Motion — short and functional; no decorative animation. */
export const duration = {
  fast: 120,
  base: 180,
  slow: 260,
} as const;

/** Pressed-state opacity, shared by every pressable surface. */
export const PRESSED_OPACITY = 0.85;

export type Spacing = keyof typeof spacing;
export type Radius = keyof typeof radius;
export type TypographyVariant = keyof typeof typography;
