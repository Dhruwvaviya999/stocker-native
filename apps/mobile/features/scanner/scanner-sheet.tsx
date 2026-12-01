import Ionicons from '@expo/vector-icons/Ionicons';
import { Modal, Text as RNText, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Pressable } from '@/components/ui';
import { typography } from '@/constants/theme';

import { ScannerView } from './scanner-view';
import type { ScannerState } from './scanner-machine';
import { isOperable, SCAN_CONTEXT_TITLE, type BarcodeLookup, type ScanContext } from './types';
import { useScanner } from './use-scanner';
import { OVERLAY_INK, OVERLAY_RIPPLE } from './overlay-ink';

/**
 * The scanner as a full-screen overlay, hosted by the screen that wants it.
 *
 * WHY THIS EXISTS ALONGSIDE THE `/scan` ROUTE. A sale is a form with unsaved
 * state — lines, quantities, prices, a customer, a half-typed note. Navigating
 * away to scan and back again either loses that or requires it to be lifted
 * into a store so it can survive the trip, and lifting a draft into global
 * state so a camera can open is the tail wagging the dog. A modal keeps the
 * form mounted, makes the scan callback an ordinary prop, and lets a scan add a
 * line and carry straight on to the next item without a navigation in between —
 * which is the entire speed argument for scanning a basket.
 *
 * The route form is still the right answer where the scan LEADS somewhere:
 * inventory and product lookup both navigate onward, so there is nothing to
 * preserve.
 *
 * IT IS THE SAME SCANNER. Same `useScanner`, same debounce, same permission
 * dance, same camera boundary — only the container differs.
 */

/**
 * How long a confirmed item stays on screen before the viewfinder comes back.
 *
 * Long enough to read a product name and a quantity; short enough that somebody
 * working through a trolley never waits for it. The scan gate is what stops the
 * label still under the lens from being counted twice when it does — see
 * `createScanGate`.
 */
const SHEET_AUTO_RESUME_MS = 900;

export interface ScannerSheetProps {
  visible: boolean;
  onClose: () => void;
  context: ScanContext;
  /** Called for each resolved scan. The sheet stays open. */
  onScanned: (lookup: BarcodeLookup) => void;
  /**
   * Whether this host can act on a resolved scan.
   *
   * Defaults to {@link isOperable} — active variant on an active product —
   * which is what a sale and a purchase order both require. A scan that fails
   * it keeps the failure feedback and its notice is not auto-dismissed.
   */
  isUsable?: (lookup: BarcodeLookup) => boolean;
  /** Drawn under the viewfinder — what has been added so far. */
  renderResult?: (state: Extract<ScannerState, { status: 'resolved' }>) => React.ReactNode;
}

export function ScannerSheet({
  visible,
  onClose,
  context,
  onScanned,
  isUsable = isOperable,
  renderResult,
}: ScannerSheetProps) {
  const insets = useSafeAreaInsets();

  const scanner = useScanner({
    // The camera follows the sheet. Closing it unmounts the preview and
    // releases the hardware — see `useScanner`, which also treats the app
    // going to the background as the same thing.
    enabled: visible,
    // The whole point of the sheet: a basket is scanned item after item, so the
    // viewfinder returns on its own rather than making somebody tap between
    // every carton. Errors still wait to be read — see the option's own note.
    autoResumeMs: SHEET_AUTO_RESUME_MS,
    isUsable,
    onResolved: (_barcode, lookup) => {
      onScanned(lookup);
    },
  });

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={onClose}
      // Not `transparent`: the viewfinder is the whole screen, and a
      // translucent modal would composite the camera over the form behind it.
      statusBarTranslucent
    >
      <View className="flex-1 bg-scrim" style={{ paddingTop: insets.top }}>
        <View className="min-h-touch-min flex-row items-center justify-between px-gutter py-2">
          {/*
            React Native's own Text in the overlay ink, not `tone="inverse"`: that
            tone is `primary-foreground`, a dark violet in the dark theme, about
            1.6:1 on the black scrim. See `overlay-ink.ts`.
          */}
          <RNText
            numberOfLines={1}
            className="flex-1"
            style={{
              color: OVERLAY_INK,
              fontSize: typography.heading.fontSize,
              lineHeight: typography.heading.lineHeight,
              fontWeight: typography.heading.fontWeight,
            }}
          >
            {SCAN_CONTEXT_TITLE[context]}
          </RNText>
          <Pressable
            onPress={onClose}
            android_ripple={OVERLAY_RIPPLE}
            accessibilityRole="button"
            accessibilityLabel="Close scanner"
            className="h-touch-min w-touch-min items-center justify-center rounded-full active:bg-surface-secondary/20"
          >
            <Ionicons name="close" size={24} color={OVERLAY_INK} />
          </Pressable>
        </View>

        <ScannerView
          context={context}
          scanner={scanner}
          {...(renderResult === undefined ? {} : { renderResult })}
        />

        {/* The camera preview goes edge to edge; only the chrome respects the
            home indicator. */}
        <View style={{ height: insets.bottom }} className="bg-background" />
      </View>
    </Modal>
  );
}
