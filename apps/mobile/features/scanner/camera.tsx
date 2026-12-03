import { CameraView, useCameraPermissions, type BarcodeType } from 'expo-camera';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Linking, Platform, type AppStateStatus, type StyleProp, type ViewStyle } from 'react-native';

import { getAppStateStatus, subscribeToAppState } from '@/lib/app-state';

import { PRODUCT_BARCODE_FORMATS, type NormalizedBarcode, type ProductBarcodeFormat } from './types';

/**
 * THE ONLY FILE IN THE APPLICATION THAT IMPORTS `expo-camera`.
 *
 * Everything above it depends on {@link NormalizedBarcode} and
 * {@link CameraPermission}, so the camera is replaceable and — the reason that
 * matters here — mockable. A test can drive the whole scanner, its debounce,
 * its lookup, its sale line, without a camera existing, because the seam is one
 * module rather than a prop threaded through six components.
 *
 * @see jest.setup.ts, which stands `expo-camera` up in memory and lets a test
 *      emit a detection.
 */

/**
 * Compile-time proof that our format list is a subset of the camera's.
 *
 * Without it, a typo in `PRODUCT_BARCODE_FORMATS` is a string the decoder
 * silently never matches — a scanner that reads six symbologies instead of
 * seven and reports nothing at all about the seventh. This assignment is
 * erased at build time and exists purely to make that a type error.
 */
const _formatsAreSupported: readonly BarcodeType[] = PRODUCT_BARCODE_FORMATS;
void _formatsAreSupported;

/** Mirrors the camera's list, narrowed to the formats this app reads. */
export const SCANNER_BARCODE_TYPES: BarcodeType[] = [...PRODUCT_BARCODE_FORMATS];

export function isProductBarcodeFormat(value: string): value is ProductBarcodeFormat {
  return (PRODUCT_BARCODE_FORMATS as readonly string[]).includes(value);
}

/* -------------------------------------------------------------------------- */
/* Permission                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Camera permission, in the four shapes a screen actually branches on.
 *
 * `blocked` is split out from `denied` because the two need DIFFERENT BUTTONS.
 * Asking again when the OS will no longer show a dialog produces a button that
 * does nothing, which reads as a broken app rather than as a setting.
 */
export type CameraPermission = 'unknown' | 'granted' | 'denied' | 'blocked';

export interface CameraPermissionApi {
  permission: CameraPermission;
  /** True while the OS dialog is up. */
  requesting: boolean;
  /** Prompts once. A no-op when the permission is already `blocked`. */
  request: () => Promise<CameraPermission>;
  /** Opens the OS settings page for this app. For `blocked` only. */
  openSettings: () => void;
  /** Re-reads the current status WITHOUT prompting. */
  refresh: () => void;
}

/**
 * Reads and requests camera permission, and never prompts on its own.
 *
 * NOTHING HERE RUNS AT MOUNT except reading the current status — `expo-camera`'s
 * hook does that without a dialog. The prompt happens only inside
 * {@link CameraPermissionApi.request}, which is wired to a button somebody
 * presses. That is the whole of the rule "do not ask for the camera at launch":
 * the ask belongs to the moment a person expressed the intent, not to a screen
 * appearing.
 */
export function useCameraPermission(): CameraPermissionApi {
  const [response, requestPermission, getPermission] = useCameraPermissions();
  const [requesting, setRequesting] = useState(false);
  const foreground = useAppForeground();

  const permission: CameraPermission =
    response === null
      ? 'unknown'
      : response.granted
        ? 'granted'
        : response.canAskAgain
          ? 'denied'
          : 'blocked';

  const request = useCallback(async (): Promise<CameraPermission> => {
    // Refusing to re-prompt when the OS has stopped showing the dialog. Calling
    // through would resolve instantly with the same refusal and look like a
    // button that does nothing.
    if (permission === 'blocked') return 'blocked';

    setRequesting(true);
    try {
      const next = await requestPermission();
      return next.granted ? 'granted' : next.canAskAgain ? 'denied' : 'blocked';
    } catch {
      // A permission request that throws is a device problem, not a refusal.
      // Reported as denied so the screen offers the manual fallback rather than
      // a dead viewfinder.
      return 'denied';
    } finally {
      setRequesting(false);
    }
  }, [permission, requestPermission]);

  const openSettings = useCallback(() => {
    void Linking.openSettings().catch(() => undefined);
  }, []);

  const refresh = useCallback(() => {
    void getPermission().catch(() => undefined);
  }, [getPermission]);

  /**
   * Re-reads the permission every time the app comes back to the foreground.
   *
   * WITHOUT THIS, "Open Settings" IS A DEAD END. `useCameraPermissions` reads
   * the native status once, in a mount effect, and installs no listener — so a
   * person who follows our own advice, switches the camera on in Settings and
   * comes back finds the scanner still insisting that camera access is off,
   * with the only remedy being to kill the app. The screen that sends them to
   * Settings is obliged to notice when they act on it.
   *
   * A read, never a prompt: `getPermission` cannot show a dialog.
   */
  useEffect(() => {
    if (!foreground) return;
    refresh();
  }, [foreground, refresh]);

  return { permission, requesting, request, openSettings, refresh };
}

/* -------------------------------------------------------------------------- */
/* Foreground tracking                                                        */
/* -------------------------------------------------------------------------- */

/**
 * States in which the preview is definitely not being looked at.
 *
 * `inactive` is included: on iOS it is the app switcher, an incoming call or
 * the control centre pulled down over the app. The camera is not visible in any
 * of them, so it should not be running in any of them.
 */
const BACKGROUND_STATES: readonly AppStateStatus[] = ['background', 'inactive'];

/**
 * Whether the app is in the foreground right now.
 *
 * The camera must be released when the app is backgrounded — for the battery,
 * and because a process holding a camera it is not showing anybody is exactly
 * what an OS privacy indicator exists to expose. `AppState` is also how the
 * scanner recovers: returning to the foreground remounts the preview rather
 * than assuming the session survived, which on Android it may not have.
 *
 * PHRASED AS "NOT BACKGROUNDED", NOT "IS ACTIVE", and the difference is not
 * pedantry. `AppState.currentState` is `null` before the native module has
 * reported in — at cold start, and for the whole life of the Jest environment,
 * where it is `undefined`. Testing for equality with `'active'` therefore reads
 * "not in the foreground" during exactly the moment a scanner opened from a
 * cold launch is mounting, and the camera never starts. Treating only the two
 * known background states as background makes an unknown value mean "carry on",
 * which is the safe direction: the worst case is a preview that starts a moment
 * early, against a viewfinder that never starts at all.
 */
export function useAppForeground(): boolean {
  const [foreground, setForeground] = useState(
    () => !BACKGROUND_STATES.includes(getAppStateStatus()),
  );

  useEffect(
    () =>
      // Through `@/lib/app-state`, not `AppState` directly: one native
      // subscription serves the camera, the query layer's focus manager and the
      // network monitor, so the number of listeners is a property of the app
      // rather than of how many things happen to be mounted.
      subscribeToAppState((status) => {
        setForeground(!BACKGROUND_STATES.includes(status));
      }),
    [],
  );

  return foreground;
}

/* -------------------------------------------------------------------------- */
/* The preview                                                                */
/* -------------------------------------------------------------------------- */

export interface BarcodeCameraProps {
  /**
   * Whether detections should be delivered.
   *
   * SEPARATE FROM MOUNTING. The preview stays live behind a result so the next
   * item can be scanned without a camera restart — restarting costs the better
   * part of a second and makes a fast counter feel slow. Mounting is the
   * caller's decision, made by rendering this component or not.
   */
  scanning: boolean;
  onScan: (barcode: NormalizedBarcode) => void;
  onError: (message: string) => void;
  torch?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * The camera preview, adapted to this app's types.
 *
 * WHY `onScan` IS HELD IN A REF: `CameraView` is a native component, and
 * changing its props re-configures the session. The scan handler closes over
 * the sale's current lines and therefore changes on every scan; passed
 * directly, every added item would reconfigure the camera mid-use. The ref
 * keeps the prop identity stable while the behaviour stays current.
 *
 * WHY THERE IS NO `active` PROP HERE: `CameraView`'s is documented iOS-only, so
 * on Android the session keeps running — and keeps holding the hardware — for a
 * screen nobody is looking at. Unmounting is the only release that works on
 * both, so the caller unmounts. It is passed through as well, because where it
 * is honoured it makes the transition smoother.
 */
export function BarcodeCamera({
  scanning,
  onScan,
  onError,
  torch = false,
  style,
}: BarcodeCameraProps) {
  // The latest props, for the stable native callbacks below. Written after each
  // commit; a ref is never written during render.
  const onScanRef = useRef(onScan);
  const onErrorRef = useRef(onError);
  const scanningRef = useRef(scanning);
  useLayoutEffect(() => {
    onScanRef.current = onScan;
    onErrorRef.current = onError;
    scanningRef.current = scanning;
  });

  const handleBarcodeScanned = useCallback((result: { type: string; data: string }): void => {
    // The first and cheapest gate. A native decoder can deliver a frame that
    // was in flight when scanning stopped, and this keeps that frame from
    // becoming a request for a screen that has already moved on.
    if (!scanningRef.current) return;

    onScanRef.current({
      value: result.data,
      format: result.type,
      at: Date.now(),
    });
  }, []);

  const handleMountError = useCallback((event: { message: string }): void => {
    onErrorRef.current(
      event.message === '' ? 'The camera could not be started.' : event.message,
    );
  }, []);

  return (
    <CameraView
      style={style}
      facing="back"
      // Never the capture flash. `flash` fires once for a photograph; a scanner
      // needs the lamp to stay on while somebody reads a dim shelf.
      enableTorch={torch}
      active
      // Audio is not recorded, and asking for the microphone alongside the
      // camera is how a barcode scanner ends up looking like a listening
      // device in a permission dialog.
      mute
      mode="picture"
      barcodeScannerSettings={{ barcodeTypes: SCANNER_BARCODE_TYPES }}
      // Passed only while scanning: `CameraView` stops decoding entirely when
      // the handler is absent, so a paused scanner costs no frame processing.
      {...(scanning ? { onBarcodeScanned: handleBarcodeScanned } : {})}
      onMountError={handleMountError}
    />
  );
}

/**
 * Whether this platform can run the scanner at all.
 *
 * Web is excluded deliberately rather than left to fail at runtime: the app's
 * web build exists for development, `getUserMedia` needs a secure origin, and a
 * viewfinder that silently never starts is worse than a screen that says so and
 * offers the manual entry that works everywhere.
 */
export const CAMERA_SUPPORTED = Platform.OS === 'ios' || Platform.OS === 'android';
