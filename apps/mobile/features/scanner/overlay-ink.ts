/**
 * The one colour chrome may use when it sits on the camera preview.
 *
 * WHY A LITERAL, WHEN LITERALS ARE OTHERWISE A BUG. Every semantic token in
 * this app flips between themes because the SURFACE BEHIND IT flips. The
 * surface behind scanner chrome is a live camera image and a fixed dark scrim,
 * and neither of those flips — so a token here does not adapt, it breaks.
 *
 * Concretely, and this was a real defect before it was a comment:
 *
 *   --color-scrim              light: 20 19 21   dark: 0 0 0
 *   --color-primary-foreground light: 255 255 255  dark: 59 9 139
 *
 * `tone="inverse"` resolves to `primary-foreground`. Over `bg-scrim` it is
 * white-on-near-black in the light theme and DARK VIOLET ON BLACK (1.6:1) in the dark
 * one — a scanner whose status line, title and manual-entry button were simply
 * not there for anybody using dark mode.
 *
 * So: chrome that sits on the preview or on the scrim uses {@link OVERLAY_INK}
 * and is legible in both themes because it does not depend on either. Anything
 * that sits on a real themed surface — the result panel, the notices — keeps
 * using semantic tones, and the surface is given to it explicitly rather than
 * inherited from the scrim.
 */
export const OVERLAY_INK = '#FFFFFF';

/** A hairline of dark behind a white mark, for light-on-light shelves. */
export const OVERLAY_INK_OUTLINE = 'rgba(0, 0, 0, 0.45)';

/**
 * The Android ripple for chrome on the scrim. The design system's ripple is
 * drawn in a themed ink, which is near-black in the light theme and would
 * vanish on the scrim, so this one is the overlay ink, a little stronger than
 * the usual 10% to read over a moving camera image.
 */
export const OVERLAY_RIPPLE = { color: 'rgba(255, 255, 255, 0.24)', borderless: false } as const;
