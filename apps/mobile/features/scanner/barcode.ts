import { BARCODE_PATTERN } from '@/features/catalog';

/**
 * Turning what a camera saw into something the catalog can be asked about.
 *
 * @see docs — `apps/api/docs/scanning.md` holds the server's half of this.
 */

/* -------------------------------------------------------------------------- */
/* Normalisation                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Characters a decoder can put around a payload that are not part of it.
 *
 * Some symbologies and some decoders append a carriage return or a line feed
 * (the "enter" a keyboard-wedge scanner would send), and a few emit a zero-width
 * or non-breaking space. Those are transport artefacts, not digits.
 *
 * NOTHING ELSE IS TOUCHED. See {@link normalizeBarcode}.
 */
const SURROUNDING_NOISE = /^[\s\u0000\u200B-\u200D\uFEFF]+|[\s\u0000\u200B-\u200D\uFEFF]+$/g;

/**
 * The one place a scanned or typed code is cleaned up.
 *
 * WHAT IT DOES: strips whitespace and control characters from the ENDS.
 *
 * WHAT IT DELIBERATELY DOES NOT DO, and why each matters:
 *
 *   - It does not strip leading zeros. `0123456789012` and `123456789012` are
 *     different identifiers, and a barcode that lost its zero would silently
 *     resolve to the wrong product or to nothing at all.
 *   - It does not parse to a number. `Number('0123456789012')` is a different
 *     value AND a lossy one past 2^53; a 64-digit ITF code is not a float.
 *   - It does not change case. The app's barcode rule admits digits only, which
 *     have no case — and upper-casing an identifier "just to be safe" is how a
 *     rule nobody agreed to gets applied to a future alphanumeric symbology.
 *   - It does not recompute or verify a check digit. The catalog deliberately
 *     accepts in-house codes a shop prints for itself, which have none.
 *   - It does not convert UPC-A to EAN-13 by prefixing a zero. That is a real
 *     mismatch — see `apps/api/docs/scanning.md` — but inventing a digit risks
 *     resolving to a DIFFERENT product, which is worse than not resolving.
 */
export function normalizeBarcode(raw: string): string {
  return raw.replace(SURROUNDING_NOISE, '');
}

/**
 * Whether a normalised code is worth sending to the server.
 *
 * Uses `BARCODE_PATTERN` — the SAME constant the variant form validates
 * against, which itself mirrors the server's `BARCODE_PATTERN`. There is one
 * definition of "a valid barcode" in this application and this is not a second
 * one; a scanner with its own opinion would either reject codes the catalog
 * accepts or send codes the server refuses.
 */
export function isValidBarcode(value: string): boolean {
  return BARCODE_PATTERN.test(value);
}

/**
 * Normalise and validate in one step.
 *
 * Returns `null` for anything the catalog could not hold, so the caller can
 * show "Invalid barcode" without a round trip. That is not merely an
 * optimisation: a code the pattern rejects cannot be in the database, so the
 * request would be a guaranteed 400 that cost a person a second of standing
 * still.
 */
export function readBarcode(raw: string): string | null {
  const value = normalizeBarcode(raw);
  return isValidBarcode(value) ? value : null;
}

/* -------------------------------------------------------------------------- */
/* The scan gate                                                              */
/* -------------------------------------------------------------------------- */

/**
 * How long the SAME code must be out of frame before it counts as a new scan.
 *
 * This is the number that separates "the camera is still looking at the label I
 * already scanned" from "I deliberately scanned that label again". A camera
 * reports a visible barcode many times a second, so the first must be ignored
 * and the second must not be.
 */
export const SAME_CODE_QUIET_MS = 1_200;

/**
 * A short global pause after any accepted code.
 *
 * Guards the case where a second, different barcode sits in the same frame —
 * two labels on one carton, or a neighbouring box — and would otherwise be
 * accepted in the same instant as the first, before anybody could see what
 * happened. Short enough to be imperceptible; the lookup round trip is longer.
 */
export const ACCEPT_COOLDOWN_MS = 400;

export interface ScanGate {
  /**
   * Offers a detection to the gate.
   *
   * Returns `true` at most once per intentional scan. MUST be called for EVERY
   * detection, including the ones it rejects — the rejections are what keep the
   * "still in frame" clock running.
   */
  offer: (value: string, at: number) => boolean;
  /**
   * Treats every remembered code as if it had just been seen.
   *
   * FOR RESUMING AFTER A PAUSE, and it closes a hole that is otherwise easy to
   * miss. While a result is on screen the camera is given no handler at all, so
   * the gate hears nothing — and a label that never left the frame looks, by the
   * time scanning restarts, exactly like one that was taken away and brought
   * back. A phone put down still pointing at a carton would then count it again
   * every quiet window, for as long as it lay there.
   *
   * Called on resume, it restarts the absence clock from that instant: a code
   * genuinely still in frame keeps refreshing its own clock from the very next
   * frame and is never re-accepted, while one that has been moved away is
   * accepted after the usual quiet window. The cost is that a deliberate rescan
   * waits out one full window after a resume, which is the safe direction to be
   * wrong in — an extra second beats an invented unit on somebody's bill.
   */
  touch: (at: number) => void;
  /** Forgets everything. For when the camera stops, or a screen is reopened. */
  reset: () => void;
}

/**
 * Decides which camera detections are real scans.
 *
 * THE PROBLEM. `onBarcodeScanned` fires roughly per frame while a code is
 * visible — perhaps thirty times a second. Resolving each one would be thirty
 * requests for one scan. But a plain cooldown cannot be the answer either: on a
 * sale, scanning the same item three times MUST add three, and a cooldown long
 * enough to absorb a detection burst is long enough to swallow a deliberate
 * rescan.
 *
 * THE DISTINCTION. A burst has no gap in it. An intentional rescan does — the
 * label leaves the frame and comes back, or the phone moves. So the gate does
 * not measure time since the code was last ACCEPTED; it measures time since the
 * code was last SEEN. Holding a label still keeps refreshing that clock and the
 * gate never re-arms. Pulling it away for {@link SAME_CODE_QUIET_MS} lets it.
 *
 * A DIFFERENT code is not subject to that clock at all — scanning item A then
 * item B is instant, which is the whole point of scanning a basket.
 *
 * PURE, and takes its clock as an argument. There is no `Date.now()` in here,
 * no timer and no React, so the whole rule is unit-testable at any speed.
 */
export function createScanGate(options?: {
  sameCodeQuietMs?: number;
  acceptCooldownMs?: number;
}): ScanGate {
  const quietMs = options?.sameCodeQuietMs ?? SAME_CODE_QUIET_MS;
  const cooldownMs = options?.acceptCooldownMs ?? ACCEPT_COOLDOWN_MS;

  interface Sighting {
    /** Refreshed on EVERY detection, accepted or not. The "still in frame" clock. */
    seenAt: number;
    /** Whether this particular code has already been counted. */
    accepted: boolean;
  }

  /**
   * What the gate remembers, keyed by the code itself.
   *
   * PER CODE, not one "most recent sighting". Two labels in one frame make a
   * decoder alternate between them, and a single slot would read each code's
   * previous sighting as "something else has been seen since" — i.e. as
   * absence. The first label would then re-fire every cooldown while sitting
   * motionless in front of the lens: a double-add on a sale, from a phone
   * nobody moved.
   */
  const sightings = new Map<string, Sighting>();
  /** Last time ANY code was accepted. The global cooldown. */
  let lastAcceptedAt: number | null = null;

  /**
   * Drops codes that have been out of frame longer than the quiet window.
   *
   * Bounded memory without a timer, and it changes no decision: an entry past
   * the window would have satisfied the absence rule anyway, so forgetting it
   * and treating the next sighting as brand new gives the same answer. Without
   * this, a day of scanning accumulates one entry per distinct product.
   */
  /** True when `at` predates a recorded sighting or acceptance. */
  function isBeforeEverythingKnown(at: number): boolean {
    if (lastAcceptedAt !== null && at < lastAcceptedAt) return true;
    for (const sighting of sightings.values()) {
      if (at < sighting.seenAt) return true;
    }
    return false;
  }

  function forgetStale(now: number): void {
    for (const [code, sighting] of sightings) {
      if (now - sighting.seenAt >= quietMs) sightings.delete(code);
    }
  }

  return {
    offer(value: string, at: number): boolean {
      // `Date.now()` IS NOT MONOTONIC. Android corrects the clock after an NTP
      // sync — common right after a boot, or when a device rejoins a network —
      // and a person can set it by hand. A backwards jump leaves `lastAcceptedAt`
      // and every `seenAt` in the future, which makes every subsequent gap
      // negative: the gate would read "still in frame, and something was
      // accepted a moment from now" and refuse every scan until wall-clock time
      // caught up, possibly for hours, silently.
      //
      // A timestamp before anything the gate remembers cannot be a continuation
      // of it, so the honest answer is to forget and start again.
      if (isBeforeEverythingKnown(at)) {
        sightings.clear();
        lastAcceptedAt = null;
      }

      const previous = sightings.get(value);
      const absentFor = previous === undefined ? Number.POSITIVE_INFINITY : at - previous.seenAt;

      forgetStale(at);

      // ONLY a code that was already counted is held back by the absence rule.
      //
      // A code that has merely been SEEN — the second label sharing the frame,
      // rejected a moment ago because something else had just landed — must
      // stay eligible. Gating on sightings rather than on acceptances would
      // make its own presence keep refreshing its own clock, and a barcode
      // visible from the moment the scanner opened could never be scanned at
      // all.
      if (previous?.accepted === true && absentFor < quietMs) {
        sightings.set(value, { seenAt: at, accepted: true });
        return false;
      }

      // Genuinely eligible, but something else landed a moment ago. Wait out
      // the short pause so two labels in one frame cannot both fire before
      // anybody sees what happened.
      if (lastAcceptedAt !== null && at - lastAcceptedAt < cooldownMs) {
        sightings.set(value, { seenAt: at, accepted: previous?.accepted ?? false });
        return false;
      }

      sightings.set(value, { seenAt: at, accepted: true });
      lastAcceptedAt = at;
      return true;
    },

    touch(at: number): void {
      for (const [code, sighting] of sightings) {
        sightings.set(code, { seenAt: at, accepted: sighting.accepted });
      }
    },

    reset(): void {
      sightings.clear();
      lastAcceptedAt = null;
    },
  };
}
