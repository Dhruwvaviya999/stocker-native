import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable, View } from 'react-native';

import { LoadingState } from '@/components/feedback';
import { Badge, Button, Card, Divider, Text } from '@/components/ui';
import { formatPaise } from '@/lib/format';
import { LOCATION_LABEL, useVariantPositions, type Inventory } from '@/features/inventory';
import { useThemeColors } from '@/lib/theme';
import { useHasPermission } from '@/store/company-store';

import { describeScan, isOperable, type BarcodeLookup } from './types';

/**
 * What a resolved scan looks like, and what can be done with it.
 *
 * @see docs/scanning.md on the server side — in particular why availability is
 *      NOT part of the barcode lookup and is fetched separately here.
 */

const ICON_SIZE = 18;

/* -------------------------------------------------------------------------- */
/* Identity                                                                   */
/* -------------------------------------------------------------------------- */

export interface ScannedItemProps {
  lookup: BarcodeLookup;
  /** Suppresses the barcode row where the surrounding screen already shows it. */
  compact?: boolean;
}

/**
 * The identifying block: what was scanned.
 *
 * THE SKU AND THE BARCODE ARE BOTH SHOWN, and they are different things. The
 * SKU is what this business calls the item and what appears on every other
 * screen; the barcode is what the manufacturer printed. Showing only one leaves
 * somebody unable to tell whether the scanner found the right row.
 */
export function ScannedItem({ lookup, compact = false }: ScannedItemProps) {
  const { variant, product } = lookup;
  const inactive = !isOperable(lookup);

  return (
    <View className="gap-1">
      <View className="flex-row items-start gap-2">
        <Text variant="heading" numberOfLines={2} className="flex-1">
          {describeScan(lookup)}
        </Text>
        {/*
          NEUTRAL, matching the product, supplier, customer and taxonomy cards.
          "Inactive" is a state, not a problem — the same fact should not read as
          a warning here and as a neutral note four screens away. What the
          scanner adds is the CONSEQUENCE, in words, below.
        */}
        {inactive ? <Badge label="Inactive" tone="neutral" /> : null}
      </View>

      <Text variant="bodySm" tone="muted" numberOfLines={1}>
        {product.articleNo} · {variant.sku}
      </Text>

      {compact ? null : (
        <Text variant="caption" tone="subtle" numberOfLines={1}>
          Barcode {variant.barcode}
        </Text>
      )}

      <Text variant="body" weight="semibold" className="mt-1">
        {formatPaise(variant.effectiveSellingPricePaise)}
      </Text>
    </View>
  );
}

/* -------------------------------------------------------------------------- */
/* Availability                                                               */
/* -------------------------------------------------------------------------- */

export interface ScannedStockProps {
  variantId: string;
  onOpenPosition?: (position: Inventory) => void;
}

/**
 * Where the scanned item is, and how much of it.
 *
 * FETCHED SEPARATELY FROM THE LOOKUP, and deliberately. Stock belongs to the
 * inventory module, is gated by `inventory:read` rather than `product:read`,
 * and — the deciding reason — must never come from a cache. `useVariantPositions`
 * already exists for exactly this, with `staleTime: 0` and
 * `refetchOnMount: 'always'`, because a quantity somebody is about to act on
 * cannot be a number the screen happened to be holding.
 *
 * A location with no row simply does not appear; the server returns positions
 * that exist rather than a zero for every location.
 */
export function ScannedStock({ variantId, onOpenPosition }: ScannedStockProps) {
  const colors = useThemeColors();
  const canReadStock = useHasPermission('inventory:read');

  // `enabled` rather than a hidden component: a caller without `inventory:read`
  // would otherwise spend a request to collect a 403.
  const query = useVariantPositions(canReadStock ? variantId : undefined);

  if (!canReadStock) return null;

  if (query.isPending) {
    return <LoadingState label="Loading stock" size="sm" />;
  }

  if (query.isError) {
    return (
      <Text variant="bodySm" tone="muted">
        Stock could not be loaded.
      </Text>
    );
  }

  const positions = query.data ?? [];

  if (positions.length === 0) {
    return (
      <View className="flex-row items-center gap-2">
        <Ionicons name="cube-outline" size={ICON_SIZE} color={colors.subtle} />
        <Text variant="bodySm" tone="muted">
          No stock recorded at any location.
        </Text>
      </View>
    );
  }

  return (
    <View className="gap-1">
      {positions.map((position) => {
        const label = `${LOCATION_LABEL[position.location]}, ${String(position.quantity)}`;

        const row = (
          <>
            <Text variant="bodySm" tone="muted">
              {LOCATION_LABEL[position.location]}
            </Text>
            <View className="flex-row items-center gap-2">
              <Text
                variant="body"
                weight="semibold"
                tone={position.quantity === 0 ? 'destructive' : 'default'}
              >
                {position.quantity}
              </Text>
              {onOpenPosition === undefined ? null : (
                <Ionicons name="chevron-forward" size={16} color={colors.subtle} />
              )}
            </View>
          </>
        );

        // A plain row when nothing can be opened, so a screen reader does not
        // announce a button that does nothing.
        if (onOpenPosition === undefined) {
          return (
            <View
              key={position.id}
              className="min-h-touch-min flex-row items-center justify-between"
              // `accessible` is what makes the composed label reach a screen
              // reader. Without it React Native ignores `accessibilityLabel` on
              // a View and reads the two child Texts separately, so "Shop" and
              // "12" arrive as unrelated fragments.
              accessible
              accessibilityLabel={label}
            >
              {row}
            </View>
          );
        }

        return (
          <Pressable
            key={position.id}
            onPress={() => onOpenPosition(position)}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint="Opens this stock position"
            className="min-h-touch-min flex-row items-center justify-between rounded-md px-1 active:bg-surface-secondary"
          >
            {row}
          </Pressable>
        );
      })}
    </View>
  );
}

/* -------------------------------------------------------------------------- */
/* Actions                                                                    */
/* -------------------------------------------------------------------------- */

export interface ScanActionsProps {
  lookup: BarcodeLookup;
  onStockIn: () => void;
  onStockOut: () => void;
  onOpenProduct: () => void;
  onScanAgain: () => void;
}

/**
 * What a scan can lead to, filtered by what this person may actually do.
 *
 * PERMISSION-GATED, and the gate hides rather than disables. A greyed "Stock
 * out" invites a tap and answers with a refusal; STAFF who will never hold
 * `inventory:adjust` should simply not be shown a shape of the app they cannot
 * use. The server checks independently — this only decides what is offered.
 *
 * INACTIVE VARIANTS GET NO OPERATIONAL ACTIONS AT ALL. The barcode still
 * resolved, and saying so is useful ("this is the discontinued one"), but
 * inventory and sales refuse an inactive variant and a button whose only
 * outcome is a 409 is worse than no button.
 */
export function ScanActions({
  lookup,
  onStockIn,
  onStockOut,
  onOpenProduct,
  onScanAgain,
}: ScanActionsProps) {
  const canStockIn = useHasPermission('inventory:stock_in');
  const canStockOut = useHasPermission('inventory:stock_out');
  const operable = isOperable(lookup);

  return (
    <View className="gap-2">
      {operable && canStockIn ? (
        <Button label="Stock in" leftIcon="arrow-down-circle" fullWidth onPress={onStockIn} />
      ) : null}

      {operable && canStockOut ? (
        <Button
          label="Stock out"
          variant="destructive"
          leftIcon="arrow-up-circle"
          fullWidth
          onPress={onStockOut}
        />
      ) : null}

      {operable ? null : (
        <Card padding="md" variant="flat">
          <Text variant="bodySm" tone="muted">
            {lookup.variant.isActive
              ? 'This product is inactive, so it cannot take new stock movements or be sold.'
              : 'This variant is inactive, so it cannot take new stock movements or be sold.'}
          </Text>
        </Card>
      )}

      <Button label="Open product" variant="outline" fullWidth onPress={onOpenProduct} />
      <Button label="Scan another" variant="ghost" fullWidth onPress={onScanAgain} />
    </View>
  );
}

/* -------------------------------------------------------------------------- */
/* The composed panel                                                         */
/* -------------------------------------------------------------------------- */

export interface ScanResultPanelProps extends ScanActionsProps {
  onOpenPosition?: (position: Inventory) => void;
}

/**
 * Identity, stock and actions — the inventory scanner's whole result.
 *
 * The stock section is omitted ENTIRELY, dividers included, for a caller
 * without `inventory:read`. `ScannedStock` returns null for them, which left
 * two rules stacked against each other with nothing between: a visual seam
 * announcing a section that was not there.
 */
export function ScanResultPanel({
  lookup,
  onOpenPosition,
  ...actions
}: ScanResultPanelProps) {
  const showStock = useHasPermission('inventory:read');

  return (
    <View className="gap-4 px-gutter py-4">
      <ScannedItem lookup={lookup} />
      <Divider />
      {showStock ? (
        <>
          <ScannedStock
            variantId={lookup.variant.id}
            {...(onOpenPosition === undefined ? {} : { onOpenPosition })}
          />
          <Divider />
        </>
      ) : null}
      <ScanActions lookup={lookup} {...actions} />
    </View>
  );
}
