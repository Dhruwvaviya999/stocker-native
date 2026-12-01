import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Text as RNText, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Pressable } from '@/components/ui';
import { typography } from '@/constants/theme';
import { OVERLAY_INK, OVERLAY_RIPPLE } from '@/features/scanner';
import {
  isScanContext,
  ScanResultPanel,
  ScannerView,
  SCAN_CONTEXT_TITLE,
  useScanner,
  type BarcodeLookup,
  type ScanContext,
} from '@/features/scanner';

/**
 * The scanner, as a screen.
 *
 * OUTSIDE THE TAB BAR, and deliberately not a seventh tab. Six tabs already put
 * each target close to the minimum comfortable size on a phone, and scanning is
 * something you arrive at FROM a job — counting stock, ringing up a sale — not
 * a place you go. Every entry point is a button on the screen that owns the
 * job.
 *
 * TWO CONTEXTS LIVE HERE, and both navigate onward:
 *
 *   inventory  the result offers stock in / stock out / open the product
 *   lookup     the result IS the product, so it goes straight there
 *
 * `sale` and `purchase` deliberately do NOT route here. Those screens hold an
 * unsaved draft, and navigating away from a half-written sale to open a camera
 * would mean lifting that draft into global state to survive the trip. They use
 * `ScannerSheet` instead, which keeps the form mounted — see that file.
 *
 * THE ROUTE PARAMETER IS UNTRUSTED, like any other. `context` is checked
 * against the closed set before it selects anything, so a hand-typed deep link
 * cannot produce a screen with an undefined handler.
 */
export default function ScanScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ context?: string }>();

  const context: ScanContext = isScanContext(params.context) ? params.context : 'lookup';

  // Focus, not mount. Expo Router keeps a pushed screen mounted underneath the
  // one that replaced it, so a scanner that watched only its mount would keep
  // the camera — and the privacy indicator — running behind the stock form it
  // just opened.
  const [focused, setFocused] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => {
        setFocused(false);
      };
    }, []),
  );

  const goBack = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    // A deep link straight into the scanner has nothing to go back to.
    router.replace('/inventory');
  }, [router]);

  const openProduct = useCallback(
    (productId: string): void => {
      router.push({ pathname: '/products/[id]', params: { id: productId } });
    },
    [router],
  );

  const handleResolved = useCallback(
    (_barcode: string, lookup: BarcodeLookup): void => {
      // Product lookup has nothing to decide: the answer to "what is this?" is
      // the product page, and making somebody tap through a summary to reach it
      // would be a screen that exists only to be dismissed.
      //
      // `replace`, not `push`: after arriving at the product, "back" should
      // return to whatever opened the scanner, not to a viewfinder that would
      // immediately re-scan the label still under the lens.
      if (context === 'lookup') {
        router.replace({ pathname: '/products/[id]', params: { id: lookup.product.id } });
      }
      // `inventory` deliberately does nothing here. The result panel appears and
      // the person chooses — a scan must never move stock on its own.
    },
    [context, router],
  );

  const scanner = useScanner({ enabled: focused, onResolved: handleResolved });

  const openOperation = useCallback(
    (kind: 'stock-in' | 'stock-out', variantId: string): void => {
      // The EXISTING operation route, prefilled with the variant. There is no
      // scanner-specific stock form: `/inventory/operation` already renders all
      // five operations from one config table, already generates the
      // idempotency key, already reads live availability before letting a
      // quantity be typed, and already reports what the server actually did. A
      // second form would be a second place for all of that to drift.
      router.push({
        pathname: '/inventory/operation',
        params: { kind, variantId },
      });
    },
    [router],
  );

  return (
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
          onPress={goBack}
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
        renderResult={(state) => (
          <ScanResultPanel
            lookup={state.lookup}
            onStockIn={() => openOperation('stock-in', state.lookup.variant.id)}
            onStockOut={() => openOperation('stock-out', state.lookup.variant.id)}
            onOpenProduct={() => openProduct(state.lookup.product.id)}
            onScanAgain={scanner.resume}
            onOpenPosition={(position) => {
              router.push({ pathname: '/inventory/[id]', params: { id: position.id } });
            }}
          />
        )}
      />

      <View style={{ height: insets.bottom }} className="bg-background" />
    </View>
  );
}
