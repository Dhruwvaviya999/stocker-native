import { Text as RNText, View } from 'react-native';

import { typography } from '@/constants/theme';

import { OVERLAY_INK, OVERLAY_INK_OUTLINE } from './overlay-ink';

/**
 * The aiming frame drawn over the camera preview.
 *
 * FOUR CORNERS, NOT A BOX. A closed rectangle over a live preview competes with
 * the thing it is pointing at: it reads as a border on the image rather than as
 * a target, and in poor light the line and a shelf edge look the same. Corner
 * brackets say "inside here" while leaving the middle of the picture — the part
 * somebody is actually aiming — completely clear.
 *
 * NOTHING HERE ANIMATES. A sweeping laser line is decoration that costs a frame
 * callback for as long as the screen is open and tells the user nothing the
 * corners have not already said. What the scanner is doing is reported in words
 * by the status strip, which a screen reader can also read.
 *
 * ── Why this file uses literal colours ──────────────────────────────────────
 *
 * Everywhere else in the app, a hard-coded colour is a bug: the semantic tokens
 * are what make light and dark one change. Here they are the bug. `bg-surface`
 * and `text-foreground` invert between themes because the SURFACE BEHIND THEM
 * inverts — and the surface behind this component is a live camera image, which
 * does not. `primary-foreground` in particular is white in light mode and
 * near-black in dark: brackets drawn with it would disappear against a dark
 * shelf for exactly the users most likely to be standing in one.
 *
 * So the overlay is fixed: white marks, dark hairline outlines and a dark
 * scrim, in both themes. The outline is what keeps a white bracket visible
 * against a white carton, which is the other half of the same problem.
 */

/** Wide and short. Retail barcodes are far wider than they are tall, and a
 *  square frame invites people to fill it with the whole box. */
const FRAME_ASPECT_RATIO = 1.6;
const FRAME_WIDTH_RATIO = '78%';
const CORNER_LENGTH = 30;
const CORNER_THICKNESS = 3;

const MARK = OVERLAY_INK;
const MARK_OUTLINE = OVERLAY_INK_OUTLINE;

type CornerPosition = 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight';

const ARM_BASE = {
  position: 'absolute',
  backgroundColor: MARK,
  borderWidth: 1,
  borderColor: MARK_OUTLINE,
  borderRadius: CORNER_THICKNESS,
} as const;

function Corner({ position, opacity }: { position: CornerPosition; opacity: number }) {
  const isTop = position === 'topLeft' || position === 'topRight';
  const isLeft = position === 'topLeft' || position === 'bottomLeft';

  const anchor = {
    ...(isTop ? { top: 0 } : { bottom: 0 }),
    ...(isLeft ? { left: 0 } : { right: 0 }),
  };

  return (
    <View pointerEvents="none" style={{ position: 'absolute', opacity, ...anchor }}>
      <View style={{ ...ARM_BASE, width: CORNER_LENGTH, height: CORNER_THICKNESS, ...anchor }} />
      <View style={{ ...ARM_BASE, width: CORNER_THICKNESS, height: CORNER_LENGTH, ...anchor }} />
    </View>
  );
}

export interface ScanFrameProps {
  /** One short sentence under the frame, chosen by the scan context. */
  hint: string;
  /** Fades the marks while the scanner is not accepting codes. */
  dimmed?: boolean;
}

export function ScanFrame({ hint, dimmed = false }: ScanFrameProps) {
  return (
    <View
      pointerEvents="none"
      className="flex-1 items-center justify-center"
      // Deliberately not a screen-reader target. A camera preview and a pair of
      // brackets have nothing to announce, and a focus stop here would be a
      // dead end between the header and the controls. Everything a
      // non-sighted user needs is said in words by `ScannerStatusStrip`, which
      // is a live region, and the manual-entry path does not need the camera at
      // all.
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={{ width: FRAME_WIDTH_RATIO, aspectRatio: FRAME_ASPECT_RATIO }}>
        <Corner position="topLeft" opacity={dimmed ? 0.35 : 1} />
        <Corner position="topRight" opacity={dimmed ? 0.35 : 1} />
        <Corner position="bottomLeft" opacity={dimmed ? 0.35 : 1} />
        <Corner position="bottomRight" opacity={dimmed ? 0.35 : 1} />
      </View>

      {/*
        On its own pill rather than straight onto the preview. Text laid over a
        camera image is legible against a dark shelf and invisible against a
        white carton, and the one sentence that must survive bad lighting is the
        one explaining what to do about it.
      */}
      <View className="mt-6 max-w-[300px] rounded-full bg-scrim/75 px-4 py-2">
        {/*
          React Native's own Text, not the design system's. `@/components/ui`
          Text deliberately refuses a `style` prop so that colour can only come
          from a semantic tone — which is exactly right everywhere else, and
          wrong here, where the ink must stay light in both themes because the
          scrim behind it is dark in both. The type ramp is taken from the same
          `typography` table the design system uses, so the size still matches.
        */}
        <RNText
          style={{
            color: MARK,
            fontSize: typography.bodySm.fontSize,
            lineHeight: typography.bodySm.lineHeight,
            textAlign: 'center',
          }}
        >
          {hint}
        </RNText>
      </View>
    </View>
  );
}
