import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Pressable, View } from 'react-native';

import { EmptyState, ErrorState, LoadingState } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { Badge, Button, Card, Divider, Text } from '@/components/ui';
import {
  getStockErrorMessage,
  LOCATION_LABEL,
  groupMovements,
  MovementEntryRow,
  OPERATION_CONFIG,
  ReorderSettingsCard,
  StockStateBadge,
  useInventoryDetail,
  useVariantPositions,
  VariantStockCard,
  type OperationKind,
} from '@/features/inventory';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { useHasPermission } from '@/store/company-store';

const ACTION_ICON_SIZE = 20;

/**
 * The quick actions, in two tiers.
 *
 * ============ WHY NOT ONE ROW OF FIVE EQUAL BUTTONS ============
 * Because they are not equal. Stock in and stock out are what somebody does
 * twenty times a day standing at a shelf; a transfer moves value between
 * locations and an adjustment overwrites a recorded count with a person's word.
 * Rendering all five identically makes the supervisory pair as easy to hit as
 * the everyday pair, which is precisely backwards — and it makes the two
 * anybody actually wants harder to find among the three they rarely need.
 *
 * So: the everyday pair gets full-width buttons at the top, and the rest sit
 * below as smaller controls. Nothing is hidden — a manager can still reach an
 * adjustment in one tap — it simply is not shouting.
 * ==============================================================
 */
const PRIMARY_ACTIONS: readonly OperationKind[] = ['stock-in', 'stock-out'];
const SECONDARY_ACTIONS: readonly OperationKind[] = ['transfer', 'adjustment', 'return'];

interface QuickActionProps {
  kind: OperationKind;
  onPress: () => void;
}

function QuickAction({ kind, onPress }: QuickActionProps) {
  const colors = useThemeColors();
  const config = OPERATION_CONFIG[kind];

  // Semantic, not decorative: green adds, red removes, blue moves, amber
  // overwrites a recorded figure with a person's word.
  const ink =
    config.direction === 'increase'
      ? colors.success
      : config.direction === 'decrease'
        ? colors.destructive
        : config.direction === 'set'
          ? colors.warning
          : colors.primary;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={config.title}
      accessibilityHint={config.description}
      className={cn(
        'min-h-touch-min flex-1 items-center justify-center gap-1 rounded-lg border border-border py-3',
        'active:bg-surface-secondary',
      )}
    >
      <Ionicons name={config.icon} size={ACTION_ICON_SIZE} color={ink} />
      <Text variant="caption" weight="medium" numberOfLines={1}>
        {config.title}
      </Text>
    </Pressable>
  );
}

/**
 * One stock position: what is here, and how it got that way.
 *
 * The recent movements come from the same request as the quantity, so the
 * number and its explanation can never disagree on this screen.
 */
export default function InventoryDetailScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const inventoryId = params.id;

  const detailQuery = useInventoryDetail(inventoryId);
  // Fetched separately and never blocking: the position above renders the
  // moment the detail arrives, and the all-locations card fills in behind it.
  const positionsQuery = useVariantPositions(
    detailQuery.data?.inventory.product?.variantId,
  );

  // Permissions gate what is OFFERED. The server checks again on every request,
  // so a missing button is a courtesy, never the protection.
  const permissions: Record<OperationKind, boolean> = {
    'stock-in': useHasPermission('inventory:stock_in'),
    'stock-out': useHasPermission('inventory:stock_out'),
    transfer: useHasPermission('inventory:transfer'),
    adjustment: useHasPermission('inventory:adjust'),
    return: useHasPermission('inventory:return'),
  };
  const canViewHistory = useHasPermission('inventory:history');
  const canRaisePurchase = useHasPermission('purchase:create');

  if (detailQuery.isPending) {
    return (
      <Screen>
        <Header title="Stock" onBack={() => router.back()} />
        <LoadingState label="Loading stock position" />
      </Screen>
    );
  }

  if (detailQuery.isError) {
    return (
      <Screen>
        <Header title="Stock" onBack={() => router.back()} />
        <ErrorState
          description={getStockErrorMessage(detailQuery.error)}
          onRetry={() => {
            void detailQuery.refetch();
          }}
        />
      </Screen>
    );
  }

  const { inventory, recentMovements } = detailQuery.data;
  const positions = positionsQuery.data ?? [];
  const recentEntries = groupMovements(recentMovements);
  const { product } = inventory;
  const title = product === null ? 'Unknown item' : product.articleName || product.sku;
  const attributes =
    product === null
      ? []
      : [product.size, product.color].filter(
          (part): part is string => part !== undefined && part !== '',
        );
  const primaryActions = PRIMARY_ACTIONS.filter((kind) => permissions[kind]);
  const secondaryActions = SECONDARY_ACTIONS.filter((kind) => permissions[kind]);
  const hasActions = primaryActions.length + secondaryActions.length > 0;

  function openOperation(kind: OperationKind): void {
    if (product === null) return;
    router.push({
      pathname: '/inventory/operation',
      params: { kind, variantId: product.variantId, location: inventory.location },
    });
  }

  return (
    <Screen scroll>
      <Header title={title} subtitle={attributes.join(' / ')} onBack={() => router.back()} />

      <View className="gap-4 py-4">
        <Card padding="lg" className="items-center gap-1">
          <Badge label={LOCATION_LABEL[inventory.location]} tone="neutral" size="md" />
          <Text
            variant="display"
            weight="bold"
            /*
             * Toned from the STORED state, not from a comparison made here — so
             * a position that is low but not empty reads as needing attention
             * rather than as fine, and always agrees with the badge under it.
             */
            tone={
              inventory.stockState === 'OUT_OF_STOCK'
                ? 'destructive'
                : inventory.stockState === 'LOW'
                  ? 'warning'
                  : 'default'
            }
          >
            {inventory.quantity}
          </Text>
          <Text variant="bodySm" tone="muted">
            units on hand
          </Text>
          <StockStateBadge
            state={inventory.stockState}
            showNormal
            muted={!inventory.isReorderEnabled}
            size="md"
            className="mt-1"
          />
        </Card>

        {/*
          Every location this variant sits at, with a total. The question that
          follows "how many at the Shop?" is always "and are there more out the
          back?" — see `VariantStockCard`.
        */}
        <VariantStockCard
          positions={positions}
          highlightId={inventory.id}
          onSelect={(selected) => { router.push(`/inventory/${selected.id}`); }}
        />

        {/*
          ============ THE ONE PLACE REPLENISHMENT IS OFFERED ============
          Only when this position actually needs attention, and only to
          somebody who may raise an order. It NAVIGATES — the purchase form
          opens prefilled with the variant and the suggested quantity, and
          nothing is created until a person fills in a supplier and saves.

          There is no auto-ordering anywhere in this application, and this
          button is the closest it comes: a shortcut past a catalog search,
          not a decision taken on somebody's behalf.
          ================================================================
        */}
        {canRaisePurchase && product !== null && inventory.stockState !== 'NORMAL' ? (
          <Button
            label="Create purchase order"
            variant="secondary"
            leftIcon="cart-outline"
            fullWidth
            accessibilityHint="Opens a new purchase order with this item filled in"
            onPress={() => {
              router.push({
                pathname: '/purchases/new',
                params: {
                  variantId: product.variantId,
                  label: title,
                  subLabel: [product.articleNo, product.sku].filter((part) => part !== '').join(' · '),
                  // The server's suggestion, or blank. Never a guess made here:
                  // a number this screen invented would look just as
                  // authoritative as one somebody configured.
                  quantity:
                    inventory.suggestedReplenishment === null ||
                    inventory.suggestedReplenishment === 0
                      ? ''
                      : String(inventory.suggestedReplenishment),
                },
              });
            }}
          />
        ) : null}

        <ReorderSettingsCard position={inventory} />

        {product === null ? null : (
          <Card padding="md" className="gap-2">
            <View className="flex-row justify-between">
              <Text variant="bodySm" tone="muted">
                Article
              </Text>
              <Text variant="bodySm" weight="medium">
                {product.articleNo}
              </Text>
            </View>
            <View className="flex-row justify-between">
              <Text variant="bodySm" tone="muted">
                SKU
              </Text>
              <Text variant="bodySm" weight="medium">
                {product.sku}
              </Text>
            </View>
            {product.barcode === undefined ? null : (
              <View className="flex-row justify-between">
                <Text variant="bodySm" tone="muted">
                  Barcode
                </Text>
                <Text variant="bodySm" weight="medium">
                  {product.barcode}
                </Text>
              </View>
            )}
          </Card>
        )}

        {hasActions && product !== null ? (
          <View className="gap-2">
            <Text variant="label" weight="semibold" tone="muted">
              ACTIONS
            </Text>
            {/*
              Wrapped rather than a horizontal scroll: an action that is off the
              edge of the screen is one somebody will not find, and these are
              the reason the screen exists.
            */}
            {/*
              The everyday pair, full width and unmissable. A person at a
              counter reaches for one of these; everything else is occasional.
            */}
            {primaryActions.length === 0 ? null : (
              <View className="flex-row gap-2">
                {primaryActions.map((kind) => (
                  <Button
                    key={kind}
                    label={OPERATION_CONFIG[kind].title}
                    leftIcon={OPERATION_CONFIG[kind].icon}
                    variant={kind === 'stock-out' ? 'secondary' : 'primary'}
                    onPress={() => { openOperation(kind); }}
                    accessibilityHint={OPERATION_CONFIG[kind].description}
                    className="flex-1"
                  />
                ))}
              </View>
            )}

            {/*
              The supervisory rest, deliberately quieter. Still one tap away —
              a manager correcting a count should not have to hunt — but not
              competing with the two above for a thumb.
            */}
            {secondaryActions.length === 0 ? null : (
              <View className="flex-row flex-wrap gap-2">
                {secondaryActions.map((kind) => (
                  <QuickAction key={kind} kind={kind} onPress={() => openOperation(kind)} />
                ))}
              </View>
            )}
          </View>
        ) : null}

        {canViewHistory ? (
          <View className="gap-2">
            <View className="flex-row items-center justify-between">
              <Text variant="label" weight="semibold" tone="muted">
                RECENT MOVEMENTS
              </Text>
              {product === null ? null : (
                <Pressable
                  onPress={() =>
                    router.push({
                      pathname: '/inventory/movements',
                      params: { variantId: product.variantId },
                    })
                  }
                  accessibilityRole="button"
                  accessibilityLabel="See all movements for this item"
                  className="h-touch-min justify-center px-2 active:opacity-60"
                >
                  <Text variant="bodySm" tone="primary" weight="medium">
                    See all
                  </Text>
                </Pressable>
              )}
            </View>

            <Card padding="none">
              {recentEntries.length === 0 ? (
                <EmptyState
                  icon="time-outline"
                  title="No movements yet"
                  description="Every stock change for this position will appear here."
                />
              ) : (
                recentEntries.map((entry, index) => (
                  <View key={entry.key}>
                    {index === 0 ? null : <Divider />}
                    {/*
                      Already scoped to one variant, so the item line would
                      repeat this screen's own title on every row.

                      Grouped, so a transfer whose two legs both appear reads as
                      the one operation it was. A leg whose partner is at
                      another position renders alone and still names where the
                      stock went.
                    */}
                    <MovementEntryRow entry={entry} hideProduct />
                  </View>
                ))
              )}
            </Card>
          </View>
        ) : null}
      </View>
    </Screen>
  );
}
