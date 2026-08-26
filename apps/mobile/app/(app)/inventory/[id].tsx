import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Pressable, View } from 'react-native';

import { EmptyState, ErrorState, LoadingState } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { Badge, Card, Divider, Text } from '@/components/ui';
import {
  getStockErrorMessage,
  LOCATION_LABEL,
  MovementRow,
  OPERATION_CONFIG,
  ReorderSettingsCard,
  StockStateBadge,
  useInventoryDetail,
  type OperationKind,
} from '@/features/inventory';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { useHasPermission } from '@/store/company-store';

const ACTION_ICON_SIZE = 20;

/** Which operations the quick actions offer, in the order they are used. */
const QUICK_ACTIONS: readonly OperationKind[] = [
  'stock-in',
  'stock-out',
  'transfer',
  'adjustment',
  'return',
];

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
  const { product } = inventory;
  const title = product === null ? 'Unknown item' : product.articleName || product.sku;
  const attributes =
    product === null
      ? []
      : [product.size, product.color].filter(
          (part): part is string => part !== undefined && part !== '',
        );
  const allowedActions = QUICK_ACTIONS.filter((kind) => permissions[kind]);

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
              inventory.stockState === 'out_of_stock'
                ? 'destructive'
                : inventory.stockState === 'low'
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

        {allowedActions.length > 0 && product !== null ? (
          <View className="gap-2">
            <Text variant="label" weight="semibold" tone="muted">
              ACTIONS
            </Text>
            {/*
              Wrapped rather than a horizontal scroll: an action that is off the
              edge of the screen is one somebody will not find, and these are
              the reason the screen exists.
            */}
            <View className="flex-row flex-wrap gap-2">
              {allowedActions.map((kind) => (
                <QuickAction key={kind} kind={kind} onPress={() => openOperation(kind)} />
              ))}
            </View>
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
              {recentMovements.length === 0 ? (
                <EmptyState
                  icon="time-outline"
                  title="No movements yet"
                  description="Every stock change for this position will appear here."
                />
              ) : (
                recentMovements.map((movement, index) => (
                  <View key={movement.id}>
                    {index === 0 ? null : <Divider />}
                    {/* Already scoped to one variant, so the item line would
                        repeat this screen's own title on every row. */}
                    <MovementRow movement={movement} hideProduct />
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
