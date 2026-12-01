import type { ComponentPropsWithRef } from 'react';
import {
  Platform,
  Pressable as RNPressable,
  type PressableAndroidRippleConfig,
  type PressableStateCallbackType,
  type ViewStyle,
} from 'react-native';

import type { ColorToken } from '@/constants/colors';
import { useThemeColors } from '@/lib/theme';

/**
 * Opacity of the Material 3 pressed state layer the ripple paints, as a hex
 * alpha byte: 0x1A is 10%, M3's pressed token, and the same layer the
 * `-pressed` colour tokens bake in. At 12% the destructive button's red label
 * fell to 4.45:1 over its own ripple in light mode, under AA;
 * `scripts/check-contrast.mjs` reads this value and checks it.
 */
const STATE_LAYER_ALPHA = '1A';

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/**
 * Android's tap timeout. A touch that turns out to be the start of a scroll is
 * taken over by the list before this runs out, so rows and chips no longer
 * flash a ripple on every swipe. A quick tap still presses and ripples.
 */
const ANDROID_PRESS_DELAY_MS = 100;

const ROUNDED = /(^|\s)rounded-(?!none(\s|$))/;
const PRESSED_CLASS = /(^|\s)active:\S+/g;

/**
 * Clipping a view's children to its rounded corners is what keeps the ripple
 * inside them: React Native draws the ripple as a rectangle and never rounds
 * it. Android only — on iOS it would also clip the elevated shadows.
 */
const CLIP: ViewStyle = { overflow: 'hidden' };

export type PressableProps = ComponentPropsWithRef<typeof RNPressable> & {
  /**
   * Palette key of the ink the Android ripple is drawn in: the colour of the
   * content on this surface, as M3 state layers use the "on" colour (so
   * `primaryForeground` on a solid primary fill, `primary` on a tonal one).
   * Defaults to `foreground`. `'none'` for scrims and backdrops, which dismiss
   * rather than act.
   */
  ripple?: ColorToken | 'none';
};

/**
 * The Android ripple for an ink: a 10% state layer. Drawn in the foreground
 * when the view is clipped to rounded corners — the foreground is painted after
 * the corner clip, the background before it.
 */
export function rippleConfig(ink: string, rounded: boolean): PressableAndroidRippleConfig {
  return {
    color: HEX_COLOR.test(ink) ? `${ink}${STATE_LAYER_ALPHA}` : ink,
    borderless: false,
    foreground: rounded,
  };
}

/** Whether a className gives the view rounded corners (`rounded-none` does not). */
export function hasRoundedCorners(className: string | undefined): boolean {
  return className !== undefined && ROUNDED.test(className);
}

/**
 * Drops the `active:` classes. On Android the ripple is the pressed state; a
 * second pressed fill under it would paint the state layer twice.
 */
export function withoutPressedClasses(className: string): string {
  return className.replace(PRESSED_CLASS, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * React Native's Pressable with the Material 3 pressed ripple on Android.
 *
 * Every tappable thing in the app goes through this one, so a tap always
 * answers with a ripple (ESLint flags a raw import, and a Jest guard checks
 * it too). iOS and web have no ripple: there, the `active:` classes the
 * components carry are the pressed state, and this renders the plain Pressable.
 */
export function Pressable({
  ripple = 'foreground',
  android_ripple,
  className,
  style,
  unstable_pressDelay,
  ...rest
}: PressableProps) {
  const colors = useThemeColors();

  if (Platform.OS !== 'android') {
    return (
      <RNPressable
        className={className}
        style={style}
        unstable_pressDelay={unstable_pressDelay}
        {...rest}
      />
    );
  }

  const rounded = hasRoundedCorners(className);
  const config =
    android_ripple != null
      ? { ...android_ripple, foreground: android_ripple.foreground ?? rounded }
      : ripple === 'none'
        ? undefined
        : rippleConfig(colors[ripple], rounded);

  return (
    <RNPressable
      android_ripple={config}
      unstable_pressDelay={unstable_pressDelay ?? ANDROID_PRESS_DELAY_MS}
      className={config && className !== undefined ? withoutPressedClasses(className) : className}
      style={rounded ? withClip(style) : style}
      {...rest}
    />
  );
}

function withClip(style: PressableProps['style']): PressableProps['style'] {
  if (typeof style === 'function') {
    return (state: PressableStateCallbackType) => [style(state), CLIP];
  }
  return [style, CLIP];
}
