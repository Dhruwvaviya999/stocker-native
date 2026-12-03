import type { BarcodeLookup } from './types';

/**
 * The scanner's state, as one value.
 *
 * A DISCRIMINATED UNION RATHER THAN FLAGS. The obvious shape for this screen is
 * four booleans — `isLoading`, `isScanning`, `isResolving`, `hasPermission` —
 * and that shape has sixteen combinations of which about five are reachable.
 * The unreachable ones are not theoretical: "resolving and scanning" is what
 * produces a request storm, and "denied and scanning" is a black rectangle with
 * a spinner over it. Here they cannot be written down.
 *
 * Every state that carries data carries it IN the state, so a screen rendering
 * `not_found` cannot fail to have the barcode to show, and a screen rendering
 * `scanning` has no stale result hanging off the side.
 */
export type ScannerState =
  /** Mounted, nothing asked yet. */
  | { readonly status: 'idle' }
  /** Reading the current permission, without prompting. */
  | { readonly status: 'checking_permission' }
  /** The OS dialog is up, because a person pressed a button. */
  | { readonly status: 'requesting_permission' }
  /** Refused. `canAskAgain` decides between "Allow" and "Open Settings". */
  | { readonly status: 'permission_denied'; readonly canAskAgain: boolean }
  /** The camera itself failed — no camera, mount error, hardware in use. */
  | { readonly status: 'camera_error'; readonly message: string }
  /** Live, looking for a code. The ONLY state that accepts a detection. */
  | { readonly status: 'scanning' }
  /** A code was accepted and is being resolved. Detections are ignored. */
  | { readonly status: 'resolving'; readonly barcode: string }
  /** Read something the catalog could not hold. Never sent to the server. */
  | { readonly status: 'invalid'; readonly barcode: string }
  /** Well-formed, and this company has nothing under it. */
  | { readonly status: 'not_found'; readonly barcode: string }
  /**
   * The lookup could not be completed — offline, server error, no permission.
   *
   * `offline` separates "your stockroom has no signal" from "the server refused
   * you". Both stop the scan, but only one of them is the user's to fix, and
   * painting a dead network in destructive red teaches people that the scanner
   * is broken when it is doing exactly what it should.
   */
  | {
      readonly status: 'failed';
      readonly barcode: string;
      readonly message: string;
      readonly offline: boolean;
    }
  /** Resolved to a real variant. */
  | {
      readonly status: 'resolved';
      readonly barcode: string;
      readonly lookup: BarcodeLookup;
    };

export type ScannerStatus = ScannerState['status'];

export type ScannerEvent =
  | { readonly type: 'CHECK_PERMISSION' }
  | { readonly type: 'REQUEST_PERMISSION' }
  | { readonly type: 'PERMISSION_GRANTED' }
  | { readonly type: 'PERMISSION_REFUSED'; readonly canAskAgain: boolean }
  | { readonly type: 'CAMERA_FAILED'; readonly message: string }
  | { readonly type: 'DETECTED'; readonly barcode: string }
  /**
   * A barcode somebody TYPED, which is not a detection and must not be gated
   * like one.
   *
   * Its own event because `DETECTED` is honoured only while `scanning`, and
   * that guard is exactly right for a camera and exactly wrong for a keyboard.
   * Manual entry is the path that exists FOR the states where the camera is not
   * scanning — permission refused, camera failed, a result still on screen —
   * so routing it through `DETECTED` made the fallback silently swallow its own
   * answer in every case it was built for. It is a deliberate act by a person,
   * arriving one at a time, so there is no burst to defend against.
   */
  | { readonly type: 'MANUAL_SUBMITTED'; readonly barcode: string }
  | { readonly type: 'REJECTED_INVALID'; readonly barcode: string }
  /** A typed code that the shared barcode rule refuses. Same reasoning. */
  | { readonly type: 'MANUAL_INVALID'; readonly barcode: string }
  | { readonly type: 'RESOLVED'; readonly barcode: string; readonly lookup: BarcodeLookup }
  | { readonly type: 'NOT_FOUND'; readonly barcode: string }
  | {
      readonly type: 'LOOKUP_FAILED';
      readonly barcode: string;
      readonly message: string;
      /** True when nothing reached the server. See the `failed` state. */
      readonly offline: boolean;
    }
  /** Back to the viewfinder — "Scan again", or a sale accepting the next item. */
  | { readonly type: 'RESUME' }
  /** The camera was released: screen blurred, app backgrounded, sheet closed. */
  | { readonly type: 'STOPPED' }
  /**
   * Deliberately trying a failed camera again.
   *
   * Separate from `RESUME`, which refuses to leave `camera_error` precisely so
   * that dismissing a result cannot silently re-enter a broken preview. This is
   * a person pressing a button that says so, usually after closing whatever
   * else held the camera — the common cause, and a transient one.
   */
  | { readonly type: 'RETRY_CAMERA' };

export const INITIAL_SCANNER_STATE: ScannerState = { status: 'idle' };

/**
 * The one place a scanner state changes.
 *
 * TOTAL AND PURE — every state/event pair has an answer, and an event that does
 * not apply returns the state unchanged rather than throwing. That matters
 * because several events arrive from outside React's control: a camera can
 * report a detection one tick after the screen blurred, and an in-flight lookup
 * resolves after the user has already backed out. Those must be no-ops, not
 * crashes and not resurrections of a screen that is going away.
 *
 * The rule that does the real work: **a detection is only honoured while
 * `scanning`.** Everything downstream of the camera — the request, the haptic,
 * the sale line — hangs off that single guard, which is why holding a label in
 * front of the lens cannot produce a second request even before the debounce in
 * `createScanGate` has an opinion.
 */
export function scannerReducer(state: ScannerState, event: ScannerEvent): ScannerState {
  switch (event.type) {
    case 'CHECK_PERMISSION':
      return { status: 'checking_permission' };

    case 'REQUEST_PERMISSION':
      return { status: 'requesting_permission' };

    case 'PERMISSION_GRANTED':
      // Only from a permission state. A grant arriving while a result is on
      // screen — the OS re-reporting, or a slow request settling — must not
      // wipe the result out from under a thumb that is reaching for a button.
      return state.status === 'checking_permission' ||
        state.status === 'requesting_permission' ||
        state.status === 'idle'
        ? { status: 'scanning' }
        : state;

    case 'PERMISSION_REFUSED':
      return { status: 'permission_denied', canAskAgain: event.canAskAgain };

    case 'CAMERA_FAILED':
      return { status: 'camera_error', message: event.message };

    case 'DETECTED':
      // THE GUARD. Anything not actively scanning ignores the camera entirely.
      return state.status === 'scanning'
        ? { status: 'resolving', barcode: event.barcode }
        : state;

    case 'MANUAL_SUBMITTED':
      // Accepted from ANY state but `resolving`, which is the whole point — see
      // the event's note. The one exclusion stops a second submission
      // overwriting a lookup already in flight and orphaning its answer.
      return state.status === 'resolving'
        ? state
        : { status: 'resolving', barcode: event.barcode };

    case 'REJECTED_INVALID':
      // Also only from `scanning`: this is a detection that failed the format
      // check, so it is subject to the same guard as one that passed.
      return state.status === 'scanning'
        ? { status: 'invalid', barcode: event.barcode }
        : state;

    case 'MANUAL_INVALID':
      return state.status === 'resolving'
        ? state
        : { status: 'invalid', barcode: event.barcode };

    case 'RESOLVED':
    case 'NOT_FOUND':
    case 'LOOKUP_FAILED':
      // Late answers are dropped. A lookup that settles after the user pressed
      // "Scan again" belongs to a barcode nobody is waiting for any more, and
      // showing it would replace the live viewfinder with a stale result.
      if (state.status !== 'resolving' || state.barcode !== event.barcode) {
        return state;
      }
      if (event.type === 'RESOLVED') {
        return { status: 'resolved', barcode: event.barcode, lookup: event.lookup };
      }
      if (event.type === 'NOT_FOUND') {
        return { status: 'not_found', barcode: event.barcode };
      }
      return {
        status: 'failed',
        barcode: event.barcode,
        message: event.message,
        offline: event.offline,
      };

    case 'RESUME':
      // Never out of a permission or camera failure — those are not resolved by
      // trying again, and pretending otherwise shows a dead viewfinder.
      return state.status === 'permission_denied' ||
        state.status === 'camera_error' ||
        state.status === 'checking_permission' ||
        state.status === 'requesting_permission'
        ? state
        : { status: 'scanning' };

    case 'RETRY_CAMERA':
      return state.status === 'camera_error' ? { status: 'scanning' } : state;

    case 'STOPPED':
      // Deliberately keeps permission and camera failures. Backgrounding the
      // app must not erase "you need to enable this in Settings" and send the
      // user round the loop again.
      return state.status === 'permission_denied' || state.status === 'camera_error'
        ? state
        : { status: 'idle' };
  }
}

/* -------------------------------------------------------------------------- */
/* Derived questions the UI asks                                              */
/* -------------------------------------------------------------------------- */

/**
 * Whether the camera should be mounted at all.
 *
 * MOUNTED, not merely `active`. `CameraView`'s `active` prop is documented
 * iOS-only, so on Android the session keeps running — and keeps holding the
 * hardware, the preview buffers and the battery — for a screen nobody is
 * looking at. Unmounting is the only portable release.
 */
export function shouldRunCamera(state: ScannerState): boolean {
  switch (state.status) {
    case 'scanning':
    case 'resolving':
    case 'invalid':
      return true;
    // The viewfinder stays live behind a result in the fast contexts, so the
    // next item can be scanned without a remount — see `ScannerView`.
    case 'resolved':
    case 'not_found':
    case 'failed':
      return true;
    case 'idle':
    case 'checking_permission':
    case 'requesting_permission':
    case 'permission_denied':
    case 'camera_error':
      return false;
  }
}

/** Whether the state is one a person has to act on before scanning continues. */
export function isBlocking(state: ScannerState): boolean {
  switch (state.status) {
    case 'invalid':
    case 'not_found':
    case 'failed':
    case 'resolved':
    case 'permission_denied':
    case 'camera_error':
      return true;
    case 'idle':
    case 'checking_permission':
    case 'requesting_permission':
    case 'scanning':
    case 'resolving':
      return false;
  }
}

/** The barcode the state is about, when it is about one. */
export function scannedBarcode(state: ScannerState): string | null {
  switch (state.status) {
    case 'resolving':
    case 'invalid':
    case 'not_found':
    case 'failed':
    case 'resolved':
      return state.barcode;
    default:
      return null;
  }
}
