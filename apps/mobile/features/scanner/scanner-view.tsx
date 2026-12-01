import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { ActivityIndicator, Text as RNText, View } from 'react-native';

import { LoadingState } from '@/components/feedback';
import { Pressable } from '@/components/ui';
import { typography } from '@/constants/theme';

import { BarcodeCamera, CAMERA_SUPPORTED } from './camera';
import { ManualBarcodeEntry } from './manual-barcode-entry';
import { ScanFrame } from './scan-frame';
import { CameraPermissionNotice, ScanNotice } from './scan-states';
import type { ScannerState } from './scanner-machine';
import { OVERLAY_INK, OVERLAY_RIPPLE } from './overlay-ink';
import { SCAN_CONTEXT_HINT, type ScanContext } from './types';
import type { UseScannerApi } from './use-scanner';

const CONTROL_ICON_SIZE = 22;

/**
 * The viewfinder and everything drawn over it.
 *
 * PRESENTATION ONLY. It owns no scanning rule — the state, the debounce, the
 * permission and the lookup all arrive as {@link UseScannerApi} from
 * `useScanner`. That split is what lets the same component be a full screen in
 * one place and a sheet inside the sale form in another, with one camera
 * implementation and one debounce between them.
 *
 * THE PREVIEW IS THE PAGE. There is a status strip, a frame, and two small
 * controls; anything more turns a viewfinder into a dashboard with a camera in
 * the background. What a result looks like is the caller's business — see
 * `renderResult`.
 */

export interface ScannerViewProps {
  context: ScanContext;
  scanner: UseScannerApi;
  /**
   * What to draw when a scan resolved.
   *
   * A RENDER PROP, because this is the one thing that genuinely differs between
   * contexts: a sale shows a line was added and keeps scanning, inventory shows
   * actions, lookup has already navigated away. Baking a switch in here would
   * put four features' business rules inside the camera screen.
   */
  renderResult?: (state: Extract<ScannerState, { status: 'resolved' }>) => React.ReactNode;
  /** Extra chrome under the status strip — a running basket, for instance. */
  footer?: React.ReactNode;
}

/**
 * What the scanner is doing, in words.
 *
 * A LIVE REGION, and the only part of this screen a screen reader can use. A
 * camera preview announces nothing and a frame is decoration, so if the state
 * is not said here it is not said at all.
 */
function ScannerStatusStrip({ state }: { state: ScannerState }) {
  const message = describeState(state);
  if (message === null) return null;

  return (
    <View
      className="flex-row items-center justify-center gap-2 bg-scrim/75 px-gutter py-2"
      accessibilityLiveRegion="polite"
      accessibilityRole="text"
    >
      {state.status === 'resolving' ? (
        <ActivityIndicator size="small" color={OVERLAY_INK} />
      ) : null}
      {/*
        React Native's own Text with a fixed colour, not the design system's
        `tone="inverse"`. That tone resolves to `primary-foreground`, which is
        NEAR-BLACK in the dark theme — over a black scrim it made this strip
        invisible to exactly the users most likely to be scanning in a dim
        stockroom. See `overlay-ink.ts`.
      */}
      <RNText
        numberOfLines={2}
        style={{
          color: OVERLAY_INK,
          fontSize: typography.bodySm.fontSize,
          lineHeight: typography.bodySm.lineHeight,
          textAlign: 'center',
        }}
      >
        {message}
      </RNText>
    </View>
  );
}

/** Whether the scanner is showing something it has already worked out. */
function isResultState(state: ScannerState): boolean {
  return (
    state.status === 'resolved' ||
    state.status === 'not_found' ||
    state.status === 'invalid' ||
    state.status === 'failed'
  );
}

function describeState(state: ScannerState): string | null {
  switch (state.status) {
    case 'scanning':
      return 'Ready to scan';
    case 'resolving':
      return `Looking up ${state.barcode}`;
    case 'idle':
    case 'checking_permission':
      return 'Starting the camera';
    case 'requesting_permission':
      return 'Waiting for camera permission';
    default:
      // The blocking states render their own panel, which is announced as an
      // alert. Repeating it here would read it out twice.
      return null;
  }
}

export function ScannerView({ context, scanner, renderResult, footer }: ScannerViewProps) {
  const [manualOpen, setManualOpen] = useState(false);
  const { state } = scanner;

  function submitManual(barcode: string): void {
    setManualOpen(false);
    scanner.submitManual(barcode);
  }

  /**
   * Everything the scanner says about the code it just handled.
   *
   * ONE DEFINITION, used by both the with-camera and the no-camera branch.
   * Written twice, the two would drift — and the copy that drifted would be the
   * one somebody only reaches with the camera refused, which is the copy nobody
   * looks at.
   *
   * `withScanAgain` is the only difference between them: offering "Scan again"
   * where there is no viewfinder to go back to would be a button that cannot
   * work, so that branch offers another typed barcode instead.
   */
  function renderNotices({ withScanAgain }: { withScanAgain: boolean }) {
    const again = withScanAgain
      ? { label: 'Scan again', onPress: scanner.resume }
      : { label: 'Enter another barcode', onPress: () => setManualOpen(true) };
    const alternative = withScanAgain
      ? { label: 'Enter manually', onPress: () => setManualOpen(true) }
      : undefined;

    return (
      <>
        {state.status === 'resolved' && renderResult !== undefined ? renderResult(state) : null}

        {state.status === 'not_found' ? (
          <ScanNotice
            icon="help-circle-outline"
            tone="warning"
            title="Barcode not found"
            description="No product in this company carries that barcode. Check the label, or add the barcode to the product in the catalog."
            barcode={state.barcode}
            primary={again}
            {...(alternative === undefined ? {} : { secondary: alternative })}
          />
        ) : null}

        {state.status === 'invalid' ? (
          <ScanNotice
            icon="alert-circle-outline"
            tone="warning"
            title="That is not a product barcode"
            description="Stocker reads product barcodes of 6 to 64 digits. Check the label, or type the digits printed under it."
            barcode={state.barcode}
            primary={again}
            {...(alternative === undefined ? {} : { secondary: alternative })}
          />
        ) : null}

        {state.status === 'failed' ? (
          <ScanNotice
            icon={state.offline ? 'cloud-offline-outline' : 'alert-circle-outline'}
            // Warning, not destructive, when the network is the problem. Being
            // out of signal in a stockroom is an ordinary condition, and a red
            // panel for it is how people learn to ignore red panels.
            tone={state.offline ? 'warning' : 'destructive'}
            title={state.offline ? 'No connection' : 'Could not load the product'}
            // The barcode WAS read. Saying so matters: the failure is the
            // lookup, not the scan, and the difference decides whether somebody
            // cleans the label or checks the signal.
            description={state.message}
            barcode={state.barcode}
            primary={{ ...again, label: withScanAgain ? 'Try again' : again.label }}
            {...(alternative === undefined ? {} : { secondary: alternative })}
          />
        ) : null}
      </>
    );
  }

  /**
   * A branch that replaces the viewfinder, on a surface of its own.
   *
   * NOT OPTIONAL DECORATION. Both hosts wrap this component in `bg-scrim`,
   * which is near-black in BOTH themes, and a `ScanNotice` renders its title
   * with `text-foreground` — near-black in the LIGHT theme. Returned bare, the
   * permission explanation and the camera-error panel were dark ink on a dark
   * scrim: a light-mode user saw an almost empty screen with two buttons on it.
   *
   * Anything that is not the camera preview belongs on `bg-background`, where
   * the semantic tones mean what they say.
   */
  function replacingViewfinder(children: React.ReactNode) {
    return (
      <>
        <View className="flex-1 bg-background">{children}</View>
        <ManualBarcodeEntry
          visible={manualOpen}
          onClose={() => setManualOpen(false)}
          onSubmit={submitManual}
          submitting={state.status === 'resolving'}
        />
      </>
    );
  }

  /* ---------------------------------------------------------------- */
  /* States that replace the viewfinder entirely                      */
  /* ---------------------------------------------------------------- */

  if (!CAMERA_SUPPORTED) {
    return replacingViewfinder(
      isResultState(state) ? (
        renderNotices({ withScanAgain: false })
      ) : state.status === 'resolving' ? (
        <LoadingState label={`Looking up ${state.barcode}`} />
      ) : (
        <ScanNotice
          icon="phone-portrait-outline"
          tone="neutral"
          title="Scanning needs a phone camera"
          description="Barcode scanning is available in the Stocker app on a phone or tablet. You can still find a product by typing its barcode."
          primary={{ label: 'Enter barcode', onPress: () => setManualOpen(true) }}
        />
      ),
    );
  }

  if (state.status === 'permission_denied') {
    return replacingViewfinder(
      <CameraPermissionNotice
        canAskAgain={state.canAskAgain}
        requesting={scanner.requestingPermission}
        onRequest={scanner.requestPermission}
        onOpenSettings={scanner.openSettings}
        onEnterManually={() => setManualOpen(true)}
      />,
    );
  }

  /*
    A lookup made by TYPING, with no camera available.
    ---------------------------------------------------------------------
    Reached when somebody used manual entry from the permission explanation.
    The answer is a real answer and gets the full result treatment — but there
    is no viewfinder to lay it over, so the page is the result, and the way on
    is another typed barcode rather than a "Scan again" that cannot work.

    This branch is why manual entry is a genuine fallback rather than a button
    that spends a request and shows nothing: see `MANUAL_SUBMITTED` in the
    reducer, which is the other half of the same fix.
  */
  if (scanner.permission !== 'granted') {
    return replacingViewfinder(
      state.status === 'resolving' ? (
        <LoadingState label={`Looking up ${state.barcode}`} />
      ) : isResultState(state) ? (
        renderNotices({ withScanAgain: false })
      ) : scanner.permission === 'unknown' ? (
        // The first render, before the native permission read settles. Brief,
        // but a real state — and it used to render NOTHING: a blank page with
        // no spinner, no message and no way in.
        <LoadingState label="Checking camera access" />
      ) : (
        <CameraPermissionNotice
          canAskAgain={scanner.permission === 'denied'}
          requesting={scanner.requestingPermission}
          onRequest={scanner.requestPermission}
          onOpenSettings={scanner.openSettings}
          onEnterManually={() => setManualOpen(true)}
        />
      ),
    );
  }

  if (state.status === 'camera_error') {
    return replacingViewfinder(
      <ScanNotice
        icon="videocam-off-outline"
        tone="destructive"
        title="The camera could not start"
        description={`${state.message} Close any other app using the camera and try again, or type the barcode instead.`}
        // The copy says "try again", so there is a control that does. Without
        // one this state was a dead end that outlived every exit short of
        // leaving the screen entirely — a transient failure, such as another
        // app briefly holding the camera, became permanent.
        primary={{ label: 'Try the camera again', onPress: scanner.retryCamera }}
        secondary={{ label: 'Enter barcode', onPress: () => setManualOpen(true) }}
      />,
    );
  }

  /* ---------------------------------------------------------------- */
  /* The viewfinder                                                   */
  /* ---------------------------------------------------------------- */

  return (
    <View className="flex-1 bg-scrim">
      <View className="flex-1">
        {scanner.cameraRunning ? (
          <BarcodeCamera
            style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
            scanning={scanner.scanning}
            torch={scanner.torch}
            onScan={scanner.handleDetection}
            // Surfaced, never swallowed. A preview that failed to mount is a
            // black rectangle with a frame drawn on it, and a person will keep
            // pointing it at a label until somebody tells them why nothing is
            // happening.
            onError={scanner.reportCameraError}
          />
        ) : null}

        <ScanFrame hint={SCAN_CONTEXT_HINT[context]} dimmed={!scanner.scanning} />

        {/*
          Bottom-left, not centred. A phone held one-handed puts a thumb in the
          bottom corner, and the torch is a secondary control that must not sit
          where somebody is about to tap "Enter manually".
        */}
        <View className="absolute bottom-4 left-0 right-0 flex-row items-center justify-between px-gutter">
          <Pressable
            onPress={scanner.toggleTorch}
            android_ripple={OVERLAY_RIPPLE}
            accessibilityRole="switch"
            accessibilityLabel="Flashlight"
            accessibilityState={{ checked: scanner.torch }}
            accessibilityHint="Lights the camera for dark shelves"
            className="h-touch-min w-touch-min items-center justify-center rounded-full bg-scrim/70 active:bg-scrim"
          >
            <Ionicons
              name={scanner.torch ? 'flashlight' : 'flashlight-outline'}
              size={CONTROL_ICON_SIZE}
              color={OVERLAY_INK}
            />
          </Pressable>

          <Pressable
            onPress={() => setManualOpen(true)}
            android_ripple={OVERLAY_RIPPLE}
            accessibilityRole="button"
            accessibilityLabel="Enter barcode manually"
            accessibilityHint="Opens a field to type the barcode digits"
            className="min-h-touch-min flex-row items-center gap-2 rounded-full bg-scrim/70 px-4 active:bg-scrim"
          >
            <Ionicons name="keypad-outline" size={18} color={OVERLAY_INK} />
            <RNText
              style={{
                color: OVERLAY_INK,
                fontSize: typography.bodySm.fontSize,
                lineHeight: typography.bodySm.lineHeight,
                fontWeight: '500',
              }}
            >
              Enter manually
            </RNText>
          </Pressable>
        </View>
      </View>

      <ScannerStatusStrip state={state} />

      {/* Results and notices sit BELOW the preview on a solid surface, so the
          viewfinder stays live and the next scan needs no camera restart. */}
      <View className="bg-background">
        {renderNotices({ withScanAgain: true })}
        {footer}
      </View>

      <ManualBarcodeEntry
        visible={manualOpen}
        onClose={() => setManualOpen(false)}
        onSubmit={submitManual}
        submitting={state.status === 'resolving'}
      />
    </View>
  );
}
