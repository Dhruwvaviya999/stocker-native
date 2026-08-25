import { useCallback, useEffect, useState } from 'react';

/**
 * The camera, in memory.
 *
 * `expo-camera` is a native view with no JS implementation under Jest: the real
 * `CameraView` renders nothing and `useCameraPermissions` has no module to ask.
 * This stand-in keeps the same contract and adds the one thing a real camera
 * cannot give a test — a way to say "a barcode just came into frame",
 * synchronously and at a chosen instant.
 *
 * IT IS WHY THE SCANNER IS TESTABLE AT ALL. Everything above
 * `features/scanner/camera.tsx` depends on the app's own types, so replacing
 * this one module replaces the camera for the whole application: the debounce,
 * the state machine, the lookup, the sale line and the navigation then all run
 * for real against fake detections.
 *
 * IT LIVES IN ITS OWN FILE, not inline in `jest.setup.ts`, and that is not
 * tidiness. `babel-plugin-jest-hoist` lifts a `jest.mock` factory above every
 * other statement and rejects any identifier it does not recognise — including
 * ones that appear only inside a TypeScript type annotation, which makes a
 * typed factory a build error rather than a runtime one. `require` is on its
 * allow-list, so a module reference is the sanctioned way to write a mock with
 * types. `jest.setup.ts` mocks `react-native-safe-area-context` the same way.
 *
 * @see jest.setup.ts, which installs it, and exposes `getMockCamera`.
 */

export interface MockScanResult {
  type: string;
  data: string;
}

export interface MockCameraState {
  /** Whether the next permission read reports granted. */
  granted: boolean;
  /** Whether the OS would still show a dialog. `false` means blocked. */
  canAskAgain: boolean;
  /**
   * The mounted preview's current detection handler, or `null`.
   *
   * `null` is meaningful and is asserted on: `BarcodeCamera` withholds
   * `onBarcodeScanned` entirely while the scanner is paused, so a test can
   * prove that a paused scanner is not merely ignoring frames but never being
   * handed them.
   */
  emit: ((result: MockScanResult) => void) | null;
  /**
   * How many times the OS DIALOG was raised. Pins "do not re-prompt".
   *
   * Deliberately not incremented by a silent read — see `useCameraPermissions`
   * below. Conflating the two made "the app must not prompt at mount" and "the
   * app must notice a permission granted in Settings" mutually exclusive, which
   * they are not.
   */
  requests: number;
  /** How many times the status was read WITHOUT prompting. */
  reads: number;
  /** Props of the most recently rendered preview — torch state, formats. */
  lastProps: Record<string, unknown> | null;
  /** Cumulative mounts. A remount means the camera restarted. */
  mounts: number;
  /** Mounts alive right now. Zero means the hardware was released. */
  active: number;
}

export const __state: MockCameraState = {
  granted: true,
  canAskAgain: true,
  emit: null,
  requests: 0,
  reads: 0,
  lastProps: null,
  mounts: 0,
  active: 0,
};

/** Restores the default: a working, permitted camera with no history. */
export function __reset(): void {
  __state.granted = true;
  __state.canAskAgain = true;
  __state.emit = null;
  __state.requests = 0;
  __state.reads = 0;
  __state.lastProps = null;
  __state.mounts = 0;
  __state.active = 0;
}

export interface MockCameraViewProps {
  onBarcodeScanned?: (result: MockScanResult) => void;
  onMountError?: (event: { message: string }) => void;
  enableTorch?: boolean;
  barcodeScannerSettings?: { barcodeTypes: string[] };
  [key: string]: unknown;
}

/**
 * Renders nothing and records everything.
 *
 * The mount counter is what makes the camera's LIFECYCLE observable: the app
 * releases the hardware by unmounting this component rather than by toggling a
 * prop, because `CameraView`'s own `active` is iOS-only. A test asserting that
 * backgrounding stops the camera is asserting on `active === 0` here.
 */
export function CameraView(props: MockCameraViewProps) {
  __state.lastProps = props;

  useEffect(() => {
    __state.mounts += 1;
    __state.active += 1;
    return () => {
      __state.active -= 1;
      __state.emit = null;
    };
  }, []);

  // Rebound on every render, so a test always fires the current handler.
  __state.emit = props.onBarcodeScanned ?? null;

  return null;
}

export function useCameraPermissions() {
  const read = useCallback(
    () => ({
      granted: __state.granted,
      canAskAgain: __state.canAskAgain,
      status: __state.granted ? 'granted' : 'denied',
      expires: 'never' as const,
    }),
    [],
  );

  const [response, setResponse] = useState(read);

  /** Raises the OS dialog. */
  const request = useCallback(async () => {
    __state.requests += 1;
    const next = read();
    setResponse(next);
    return next;
  }, [read]);

  /**
   * Reads the current status WITHOUT prompting.
   *
   * A DISTINCT FUNCTION, because the real `useCameraPermissions` returns
   * `[response, requestPermission, getPermission]` and only the middle one can
   * show a dialog. Returning `request` for both — as this mock first did —
   * makes a silent re-read indistinguishable from a prompt, so the app cannot
   * both refrain from prompting at mount AND notice a permission the user just
   * granted in Settings. Modelling the tuple correctly is what lets a test
   * assert each independently.
   */
  const get = useCallback(async () => {
    __state.reads += 1;
    const next = read();
    setResponse(next);
    return next;
  }, [read]);

  return [response, request, get] as const;
}
