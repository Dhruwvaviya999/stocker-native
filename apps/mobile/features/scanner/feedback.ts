import { Platform, Vibration } from 'react-native';

/**
 * The small physical confirmation that a scan landed.
 *
 * WHY REACT NATIVE'S `Vibration` AND NOT `expo-haptics`: Phase 9 adds exactly
 * one dependency, and it is the camera. `Vibration` is part of React Native,
 * needs no native module beyond the `VIBRATE` manifest entry, and delivers the
 * one thing this screen needs — a tick somebody feels through a glove while
 * looking at a shelf rather than at the phone. `expo-haptics` would give richer
 * patterns; it is not worth a second native dependency for two events.
 *
 * ALL FIRE-AND-FORGET AND ALL GUARDED. A device with no vibrator, an emulator,
 * or a web build must not turn "the scan worked" into a crash.
 */

/** A single short tick. Deliberately shorter than a notification buzz. */
const SUCCESS_MS = 18;

/**
 * Two short taps. Distinguishable from success without looking, which is the
 * point — a person sweeping a shelf feels the difference and looks up only when
 * something went wrong. The leading `0` is the initial delay Android expects.
 */
const FAILURE_PATTERN = [0, 30, 70, 30];

function canVibrate(): boolean {
  return Platform.OS === 'ios' || Platform.OS === 'android';
}

function safely(run: () => void): void {
  if (!canVibrate()) return;
  try {
    run();
  } catch {
    // A device without a vibrator is not an error worth surfacing. The screen
    // has already shown what happened.
  }
}

/** A code was read and resolved. */
export function signalScanSuccess(): void {
  safely(() => {
    Vibration.vibrate(SUCCESS_MS);
  });
}

/** A code was read and could not be used — unknown, invalid, or unreachable. */
export function signalScanFailure(): void {
  safely(() => {
    Vibration.vibrate(FAILURE_PATTERN, false);
  });
}

/** Stops anything in progress. Called when the scanner is torn down. */
export function cancelScanFeedback(): void {
  safely(() => {
    Vibration.cancel();
  });
}
