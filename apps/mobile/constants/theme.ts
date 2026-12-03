/**
 * Non-colour design tokens.
 *
 * Everything here has a matching NativeWind class, so screens should normally
 * use classes (`p-4`, `rounded-lg`, `text-body`). These constants exist for
 * layout maths and for native props that take numbers.
 *
 * The spacing match is exact only on web. Tailwind's spacing scale is rem-based,
 * and NativeWind inlines rem as 14px on iOS and Android (16px on web), so on a
 * phone every rem class is 14/16 of its web size: `p-4` is 14, not `spacing.lg`,
 * and `gap-2` is 7. Radius, type and the px aliases (`p-gutter`, `h-touch-min`)
 * are px, so they match everywhere. Where a class must line up with one of these
 * numbers, use a px value (`gap-[8px]`).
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
 * Type ramp: the Material 3 type scale, mirroring `fontSize` in
 * tailwind.config.js (the M3 role of each step is beside it). Sizes stay
 * restrained — an inventory app is read all day, so hierarchy comes from
 * weight and colour more than from size.
 */
export const typography = {
  display: { fontSize: 28, lineHeight: 36, fontWeight: '400' }, // Headline Medium
  title: { fontSize: 22, lineHeight: 28, fontWeight: '400' }, // Title Large
  heading: { fontSize: 16, lineHeight: 24, fontWeight: '500' }, // Title Medium
  subheading: { fontSize: 14, lineHeight: 20, fontWeight: '500' }, // Title Small
  body: { fontSize: 16, lineHeight: 24, fontWeight: '400' }, // Body Large
  bodySm: { fontSize: 14, lineHeight: 20, fontWeight: '400' }, // Body Medium
  label: { fontSize: 14, lineHeight: 20, fontWeight: '500' }, // Label Large
  /** Label Medium: the navigation bar's tab labels. */
  labelMd: { fontSize: 12, lineHeight: 16, fontWeight: '500' },
  caption: { fontSize: 12, lineHeight: 16, fontWeight: '400' }, // Body Small
  button: { fontSize: 14, lineHeight: 20, fontWeight: '500' }, // Label Large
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
