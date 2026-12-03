import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';

import { createScanGate, readBarcode } from './barcode';
import { useAppForeground, useCameraPermission, type CameraPermission } from './camera';
import { signalScanFailure, signalScanSuccess, cancelScanFeedback } from './feedback';
import {
  INITIAL_SCANNER_STATE,
  scannerReducer,
  shouldRunCamera,
  type ScannerState,
} from './scanner-machine';
import { useBarcodeLookup } from './use-barcode-lookup';
import type { BarcodeLookup, NormalizedBarcode } from './types';

export interface UseScannerOptions {
  /**
   * Whether this scanner is the thing on screen.
   *
   * The route host passes its focus state; the sheet host passes its `visible`.
   * Combined with foreground here, it is what releases the camera — see
   * {@link UseScannerApi.cameraRunning}.
   */
  enabled: boolean;
  /**
   * Called once per resolved scan, with the lookup.
   *
   * MUST be stable or cheap: it is held in a ref, so it may change every
   * render without disturbing the camera.
   */
  onResolved?: (barcode: string, lookup: BarcodeLookup) => void;
  /**
   * Whether a resolved scan should be treated as a SUCCESS by this host.
   *
   * A sale and a purchase order both refuse an inactive variant, so for them a
   * lookup that resolved is not necessarily a scan that worked. Without this
   * the scanner buzzed the success tick, showed the refusal, and then
   * auto-resumed 900 ms later and wiped the only explanation off the screen —
   * so the item was quietly not added and the person had been told, briefly, in
   * a way they had no reason to be looking at.
   *
   * Returning `false` keeps the failure feedback and holds the notice until it
   * is dismissed.
   */
  isUsable?: (lookup: BarcodeLookup) => boolean;
  /**
   * Return to the viewfinder this many milliseconds after a SUCCESSFUL scan.
   *
   * For the basket contexts — a sale, a purchase order — where the next item is
   * already in the other hand and a tap between every scan is the difference
   * between scanning a trolley and giving up on it. Omit it where the scan
   * LEADS somewhere and the result is a decision: the inventory scanner must
   * sit still and wait, because auto-resuming would take the Stock in button
   * away from under a thumb reaching for it.
   *
   * ONLY ON SUCCESS. A "not found", an invalid code or a failed lookup stays on
   * screen until dismissed — those are the messages somebody has to read, and a
   * scanner that flashed an error and returned to the viewfinder would teach
   * people that failures are normal and unreadable.
   */
  autoResumeMs?: number;
}

export interface UseScannerApi {
  state: ScannerState;
  /** Whether the preview should be MOUNTED. See `shouldRunCamera`. */
  cameraRunning: boolean;
  /** Whether detections should currently be honoured. */
  scanning: boolean;
  permission: CameraPermission;
  requestingPermission: boolean;
  torch: boolean;
  toggleTorch: () => void;
  /** Prompts for the camera. Wired to a button, never to a mount. */
  requestPermission: () => void;
  openSettings: () => void;
  /** The camera's detection callback. */
  handleDetection: (barcode: NormalizedBarcode) => void;
  /** Resolves a code that was typed rather than scanned. */
  submitManual: (raw: string) => void;
  /** The camera itself failed — no hardware, in use elsewhere, mount error. */
  reportCameraError: (message: string) => void;
  /** Deliberately try a failed camera again. */
  retryCamera: () => void;
  /** Back to the viewfinder. */
  resume: () => void;
}

/**
 * The scanner, assembled.
 *
 * Everything genuinely difficult about this screen lives in three pure pieces —
 * `scannerReducer`, `createScanGate`, `readBarcode` — and this hook is the wire
 * between them, the camera and the lookup. It holds no rules of its own, which
 * is what makes those three testable without React.
 *
 * THE ORDER OF THE GATES matters and is the whole of the duplicate-scan
 * defence, outermost first:
 *
 *   1. `scanning === false`            the camera is not even given a handler
 *   2. `state.status !== 'scanning'`   the reducer ignores the event
 *   3. `gate.offer(...) === false`     the code is still the one in frame
 *   4. `readBarcode() === null`        not something the catalog could hold
 *
 * Only past all four does a request happen. One and two are synchronous and
 * cannot race, which is why a label held in front of the lens produces exactly
 * one request rather than one per frame — the debounce is a refinement on top
 * of that, not the thing holding the line.
 */
export function useScanner({
  enabled,
  onResolved,
  isUsable,
  autoResumeMs,
}: UseScannerOptions): UseScannerApi {
  const [state, dispatch] = useReducer(scannerReducer, INITIAL_SCANNER_STATE);
  const [torch, setTorch] = useState(false);

  const { permission, requesting, request, openSettings } = useCameraPermission();
  const foreground = useAppForeground();
  const { lookup } = useBarcodeLookup();

  const live = enabled && foreground;

  // The torch goes off whenever the scanner stops being live, so returning to
  // it never finds the light still burning.
  const [wasLive, setWasLive] = useState(live);
  if (live !== wasLive) {
    setWasLive(live);
    if (!live) setTorch(false);
  }

  // The latest callbacks, for the native and promise callbacks below that must
  // stay stable. Written after each commit; a ref is never written during render.
  const onResolvedRef = useRef(onResolved);
  const isUsableRef = useRef(isUsable);
  useLayoutEffect(() => {
    onResolvedRef.current = onResolved;
    isUsableRef.current = isUsable;
  });

  /**
   * The barcode of a result the host refused, if the last one was refused.
   *
   * Read by the auto-resume timer so a refusal stays on screen. Cleared by the
   * next scan and by every teardown.
   */
  const unusableRef = useRef<string | null>(null);

  /**
   * The barcode this scanner is currently waiting on.
   *
   * WRITTEN WHEN THE LOOKUP STARTS AND CLEARED WHEN IT IS DEALT WITH, never
   * derived from `state` during render. `dispatch` is not synchronous, so a
   * lookup that settles before React re-renders — every cached hit, and every
   * mocked one — would find a ref still describing the PREVIOUS state and drop
   * its own answer. That is not a hypothetical: it silently broke the second
   * scan of a sale, which is the whole feature.
   *
   * It exists to answer one question from inside a promise callback: is anybody
   * still waiting for this? Closing the sheet, blurring the screen,
   * backgrounding the app and starting a different lookup all clear it.
   */
  const pendingRef = useRef<string | null>(null);

  /**
   * Aborts the request behind `pendingRef`.
   *
   * `pendingRef` already stops a stale ANSWER from being acted on. This stops
   * the stale REQUEST: closing a sheet over a dead network used to leave a
   * lookup holding a socket for the full request timeout, and sweeping a shelf
   * left one in flight per code. Guarding the effect and cancelling the work
   * are different jobs, and this app now does both.
   */
  const abortRef = useRef<AbortController | null>(null);

  /**
   * One gate per mounted scanner, and it lives exactly as long as the preview.
   *
   * There is deliberately NO injectable clock here. `createScanGate` takes its
   * timestamps as arguments and holds no timer, so the whole debounce rule is
   * unit-testable at any speed without React — which is the seam, and means a
   * second one threaded through this hook would be a knob that only pretended
   * to be the real one.
   */
  const gate = useMemo(() => createScanGate(), []);

  /**
   * Unmount teardown.
   *
   * Separate from the `live` effect above because unmounting is not the same
   * event: a sheet that is merely hidden goes through `live`, while a route
   * being popped skips straight to here. Both have to release the request, or
   * navigating away mid-lookup leaves a socket open for the request timeout.
   */
  useEffect(
    () => () => {
      abortRef.current?.abort();
      abortRef.current = null;
      cancelScanFeedback();
    },
    [],
  );

  /* ---------------------------------------------------------------------- */
  /* Permission and lifecycle                                               */
  /* ---------------------------------------------------------------------- */

  useEffect(() => {
    // Releasing: blurred, backgrounded, or closed. STOPPED deliberately keeps a
    // permission refusal on screen — see the reducer.
    if (!live) {
      dispatch({ type: 'STOPPED' });
      // An answer for a scanner that has been closed, blurred or backgrounded
      // belongs to nobody. Without this it would still add a sale line.
      pendingRef.current = null;
      // And the REQUEST behind it belongs to nobody either. Phase 9 stopped the
      // answer being acted on; this stops the phone paying for it.
      abortRef.current?.abort();
      abortRef.current = null;
      unusableRef.current = null;
      gate.reset();
      cancelScanFeedback();
      return;
    }

    // Live again. The permission is READ, never prompted for, so returning to a
    // scanner that was granted resumes silently and one that was refused shows
    // its explanation rather than a second dialog.
    switch (permission) {
      case 'granted':
        dispatch({ type: 'PERMISSION_GRANTED' });
        break;
      case 'denied':
        dispatch({ type: 'PERMISSION_REFUSED', canAskAgain: true });
        break;
      case 'blocked':
        dispatch({ type: 'PERMISSION_REFUSED', canAskAgain: false });
        break;
      case 'unknown':
        dispatch({ type: 'CHECK_PERMISSION' });
        break;
    }
  }, [live, permission, gate]);

  // The torch is a physical light on a device somebody may put in a pocket. It
  // is turned off on the way out, whatever the reason for leaving.
  useEffect(
    () => () => {
      cancelScanFeedback();
    },
    [],
  );

  const requestPermission = useCallback((): void => {
    dispatch({ type: 'REQUEST_PERMISSION' });
    void request().then((next) => {
      if (next === 'granted') {
        dispatch({ type: 'PERMISSION_GRANTED' });
        return;
      }
      dispatch({ type: 'PERMISSION_REFUSED', canAskAgain: next === 'denied' });
    });
  }, [request]);

  /* ---------------------------------------------------------------------- */
  /* Resolution                                                             */
  /* ---------------------------------------------------------------------- */

  const resolve = useCallback(
    (barcode: string, origin: 'camera' | 'manual'): void => {
      // Whatever was in flight is now obsolete by definition: this is a new
      // code, or the same code being asked about again.
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      pendingRef.current = barcode;
      unusableRef.current = null;
      dispatch(
        origin === 'camera'
          ? { type: 'DETECTED', barcode }
          : { type: 'MANUAL_SUBMITTED', barcode },
      );

      void lookup(barcode, { signal: controller.signal }).then((outcome) => {
        let usable = true;
        switch (outcome.kind) {
          case 'cancelled':
            // Nobody is waiting. No buzz, no notice, no dispatch — the state
            // machine was already moved on by whatever did the cancelling.
            return;
          case 'found':
            // THE SAME GUARD THE REDUCER APPLIES, APPLIED HERE TOO.
            //
            // The reducer drops an answer that arrives after the scanner has
            // moved on — closed, blurred, backgrounded, or already resolving a
            // different code. The CALLBACK was not tied to that outcome, so a
            // lookup settling half a second after somebody shut the sheet still
            // added a line to their sale, and one settling after a `lookup`
            // context screen navigated away still pushed a second route. The
            // dispatch was correctly ignored; the side effect was not.
            if (pendingRef.current !== barcode) return;
            pendingRef.current = null;

            // The host decides whether this counts. A variant the catalog
            // resolved but a sale cannot take is not a success, and must not
            // feel like one.
            usable = isUsableRef.current?.(outcome.lookup) ?? true;
            if (usable) signalScanSuccess();
            else signalScanFailure();

            dispatch({ type: 'RESOLVED', barcode, lookup: outcome.lookup });
            // AFTER the dispatch, so a handler that navigates or adds a sale
            // line runs against a state that already reflects the result.
            onResolvedRef.current?.(barcode, outcome.lookup);
            unusableRef.current = usable ? null : barcode;
            break;
          case 'not_found':
            // Same guard: no buzz for an answer nobody is waiting for.
            if (pendingRef.current !== barcode) return;
            pendingRef.current = null;
            signalScanFailure();
            dispatch({ type: 'NOT_FOUND', barcode });
            break;
          case 'failed':
            if (pendingRef.current !== barcode) return;
            pendingRef.current = null;
            signalScanFailure();
            dispatch({
              type: 'LOOKUP_FAILED',
              barcode,
              message: outcome.message,
              offline: outcome.offline,
            });
            break;
        }
      });
    },
    [lookup],
  );

  /* ---------------------------------------------------------------------- */
  /* Detections                                                             */
  /* ---------------------------------------------------------------------- */

  const scanning = state.status === 'scanning';
  const scanningRef = useRef(scanning);
  useLayoutEffect(() => {
    scanningRef.current = scanning;
  });

  const handleDetection = useCallback(
    (detection: NormalizedBarcode): void => {
      // Gate 2. Read from a ref rather than the closure so the camera's stable
      // handler always sees the current answer.
      if (!scanningRef.current) return;

      // Gate 3. Offered BEFORE validation, so an unreadable label sitting in
      // frame cannot re-trigger the invalid message thirty times a second.
      if (!gate.offer(detection.value, detection.at)) return;

      // Gate 4.
      const barcode = readBarcode(detection.value);
      if (barcode === null) {
        signalScanFailure();
        dispatch({ type: 'REJECTED_INVALID', barcode: detection.value });
        return;
      }

      resolve(barcode, 'camera');
    },
    [gate, resolve],
  );

  /**
   * A typed barcode.
   *
   * Goes through the SAME `readBarcode` and the SAME lookup — the only
   * difference is that it skips the gate, because a person pressing a button is
   * not a detection burst and must never be told to wait.
   */
  const submitManual = useCallback(
    (raw: string): void => {
      const barcode = readBarcode(raw);
      if (barcode === null) {
        signalScanFailure();
        dispatch({ type: 'MANUAL_INVALID', barcode: raw.trim() });
        return;
      }
      // Reset so the next camera sighting of this code is judged fresh rather
      // than as a continuation of whatever was in frame while the user typed.
      gate.reset();
      resolve(barcode, 'manual');
    },
    [gate, resolve],
  );

  /**
   * The camera could not start.
   *
   * A DISTINCT STATE, not a variant of "no permission". The two need different
   * words and different actions: a refusal is fixed in Settings, a camera in
   * use by another app is fixed by closing that app, and a device with no
   * camera at all is never fixed. Collapsing them would send somebody to a
   * Settings page where the switch is already on.
   *
   * It survives `STOPPED`, so backgrounding and returning does not silently
   * retry a camera that has already failed — see the reducer.
   */
  const reportCameraError = useCallback((message: string): void => {
    dispatch({ type: 'CAMERA_FAILED', message });
  }, []);

  /**
   * Deliberately try a camera that failed to mount.
   *
   * The panel's own copy says "close any other app using the camera and try
   * again" — which was advice with no button behind it. `RESUME` refuses to
   * leave `camera_error` on purpose, so recovering needs its own event and its
   * own control.
   */
  const retryCamera = useCallback((): void => {
    dispatch({ type: 'RETRY_CAMERA' });
  }, []);

  const resume = useCallback((): void => {
    // TOUCHED, NOT RESET. The gate heard nothing while the result was on screen
    // — the camera is given no handler at all when paused — so a label that
    // never moved is indistinguishable from one brought back, and a phone left
    // pointing at a carton would count it again every quiet window. Restarting
    // the absence clock here means a code still in frame refreshes its own from
    // the next frame onward and is never re-accepted. Resetting instead would
    // do the opposite and accept it immediately.
    gate.touch(Date.now());

    // A manual lookup can be made from `permission_denied`, so dismissing its
    // result must go BACK to the explanation rather than forward into a
    // viewfinder the OS will not allow. Without this, "Scan again" after a
    // typed barcode would leave somebody staring at a black rectangle with no
    // way to understand why.
    if (permission !== 'granted') {
      dispatch({ type: 'PERMISSION_REFUSED', canAskAgain: permission === 'denied' });
      return;
    }

    dispatch({ type: 'RESUME' });
  }, [gate, permission]);

  /**
   * Returns to the viewfinder on its own, in the basket contexts.
   *
   * KEYED ON THE BARCODE as well as the status, so scanning a second item while
   * the first result is showing schedules a fresh timer rather than inheriting
   * the old one's remaining time.
   *
   * The cleanup is the point of the effect, not an afterthought: leaving the
   * screen, backgrounding the app or scanning again must all cancel a pending
   * resume, or a scanner that was deliberately paused wakes up half a second
   * after somebody left it.
   */
  const resolvedBarcode = state.status === 'resolved' ? state.barcode : null;

  useEffect(() => {
    if (autoResumeMs === undefined || resolvedBarcode === null || !live) return undefined;

    // A result the host could not use is a message somebody has to read, so it
    // waits to be dismissed rather than disappearing on a timer.
    if (unusableRef.current === resolvedBarcode) return undefined;

    const timer = setTimeout(() => {
      // Same touch as the manual resume, and for the same reason — this path is
      // the one that makes it matter, because nobody has to be holding the
      // phone for it to fire.
      gate.touch(Date.now());
      dispatch({ type: 'RESUME' });
    }, autoResumeMs);

    return () => {
      clearTimeout(timer);
    };
  }, [autoResumeMs, resolvedBarcode, live, gate]);

  const toggleTorch = useCallback((): void => {
    setTorch((current) => !current);
  }, []);

  return {
    state,
    // `permission === 'granted'` is not redundant with the state machine: a
    // manual lookup made from `permission_denied` reaches a result state, and
    // `shouldRunCamera` says yes to those because they are the states where a
    // scanned result sits over a live preview. Without this the app would try
    // to mount a camera the OS has refused.
    cameraRunning: live && permission === 'granted' && shouldRunCamera(state),
    scanning,
    permission,
    requestingPermission: requesting,
    torch,
    toggleTorch,
    requestPermission,
    openSettings,
    handleDetection,
    submitManual,
    reportCameraError,
    retryCamera,
    resume,
  };
}

/** Re-exported so a consumer needs one import for the clock seam. */
export type { NormalizedBarcode };
