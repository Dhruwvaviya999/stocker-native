import type { ComponentPropsWithRef } from 'react';
import {
  Platform,
  Pressable as RNPressable,
  View,
  type Insets,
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
   * `primaryForeground` on a solid primary fill, `primarySubtleForeground` on a
   * tonal one).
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

/** `hitSlop` as four edges, or `null` when there is nothing to extend. */
export function hitSlopInsets(hitSlop: PressableProps['hitSlop']): Required<Insets> | null {
  if (hitSlop == null) return null;
  const insets =
    typeof hitSlop === 'number'
      ? { top: hitSlop, left: hitSlop, bottom: hitSlop, right: hitSlop }
      : {
          top: hitSlop.top ?? 0,
          left: hitSlop.left ?? 0,
          bottom: hitSlop.bottom ?? 0,
          right: hitSlop.right ?? 0,
        };
  return insets.top > 0 || insets.left > 0 || insets.bottom > 0 || insets.right > 0 ? insets : null;
}

/**
 * react-native-web ignores `hitSlop`, so on web the slop is drawn instead: an
 * empty box, absolutely positioned to reach that far past each edge of the
 * control. A click on it bubbles to the Pressable like a click on the control
 * itself, so a 28px icon button is still a 44px target there, as on iOS and
 * Android, and nothing visible changes.
 */
export function withWebHitSlop(
  children: PressableProps['children'],
  insets: Required<Insets>,
): PressableProps['children'] {
  const area = (
    <View
      aria-hidden
      style={{
        position: 'absolute',
        top: -insets.top,
        left: -insets.left,
        bottom: -insets.bottom,
        right: -insets.right,
      }}
    />
  );

  if (typeof children === 'function') {
    const render = children;
    // A render function, not a component: Pressable calls it with its state.
    function renderWithSlop(state: PressableStateCallbackType) {
      return (
        <>
          {render(state)}
          {area}
        </>
      );
    }
    return renderWithSlop;
  }
  return (
    <>
      {children}
      {area}
    </>
  );
}

/**
 * React Native's Pressable with the Material 3 pressed ripple on Android, and
 * a `hitSlop` that works on web too.
 *
 * Every tappable thing in the app goes through this one, so a tap always
 * answers with a ripple (ESLint flags a raw import, and a Jest guard checks
 * it too). iOS and web have no ripple: there, the `active:` classes the
 * components carry are the pressed state. On web the slop is drawn (see
 * `withWebHitSlop`), because react-native-web ignores the prop.
 */
export function Pressable({
  ripple = 'foreground',
  android_ripple,
  className,
  style,
  unstable_pressDelay,
  hitSlop,
  children,
  ...rest
}: PressableProps) {
  const colors = useThemeColors();

  if (Platform.OS === 'web') {
    const insets = hitSlopInsets(hitSlop);
    return (
      <RNPressable
        className={className}
        style={style}
        unstable_pressDelay={unstable_pressDelay}
        {...rest}
      >
        {insets === null ? children : withWebHitSlop(children, insets)}
      </RNPressable>
    );
  }

  if (Platform.OS !== 'android') {
    return (
      <RNPressable
        className={className}
        style={style}
        unstable_pressDelay={unstable_pressDelay}
        hitSlop={hitSlop}
        {...rest}
      >
        {children}
      </RNPressable>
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
      hitSlop={hitSlop}
      {...rest}
    >
      {children}
    </RNPressable>
  );
}

function withClip(style: PressableProps['style']): PressableProps['style'] {
  if (typeof style === 'function') {
    return (state: PressableStateCallbackType) => [style(state), CLIP];
  }
  return [style, CLIP];
}
