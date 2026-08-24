import { memo } from 'react';
import { Pressable, View } from 'react-native';

import { Badge, Text } from '@/components/ui';
import { formatPaise } from '@/features/catalog/money';
import { cn } from '@/lib/cn';

import {
  formatDate,
  PURCHASE_STATUS_ICON,
  PURCHASE_STATUS_LABEL,
  PURCHASE_STATUS_TONE,
  receivedFraction,
  receivedSummary,
} from './purchase-status';
import type { PurchaseOrderListItem } from './types';

export interface PurchaseCardProps {
  order: PurchaseOrderListItem;
  onPress: () => void;
}

/**
 * A slim progress bar, shown only once something has arrived.
 *
 * Rendered from the two quantities the row already carries rather than a third
 * stored figure, so it cannot disagree with the "60 of 100" line beside it.
 */
function ReceivingProgress({ received, ordered }: { received: number; ordered: number }) {
  const fraction = receivedFraction(received, ordered);

  return (
    <View className="h-1.5 overflow-hidden rounded-full bg-surface-secondary">
      <View
        className={cn('h-full rounded-full', fraction >= 1 ? 'bg-success' : 'bg-warning')}
        // Typed as a percentage literal so React Native accepts it as a
        // DimensionValue; a plain template string widens to `${string}%`.
        style={{ width: `${Math.round(fraction * 100)}%` as const }}
      />
    </View>
  );
}

function PurchaseCardComponent({ order, onPress }: PurchaseCardProps) {
  const showProgress = order.totalReceivedQuantity > 0;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${order.purchaseOrderNumber}, ${PURCHASE_STATUS_LABEL[order.status]}`}
      accessibilityHint="Opens this purchase order"
      className={cn(
        'min-h-touch-min gap-3 border-b border-border px-gutter py-4',
        'active:bg-surface-secondary',
      )}
    >
      <View className="flex-row items-start gap-3">
        <View className="flex-1 gap-0.5">
          {/* The number first and largest: it is what somebody has written on a
              piece of paper and is holding while they look for this row. */}
          <Text variant="body" weight="semibold" numberOfLines={1}>
            {order.purchaseOrderNumber}
          </Text>
          <Text variant="bodySm" tone="muted" numberOfLines={1}>
            {order.supplier?.name ?? 'Unknown supplier'}
          </Text>
        </View>

        <Badge
          label={PURCHASE_STATUS_LABEL[order.status]}
          tone={PURCHASE_STATUS_TONE[order.status]}
          icon={PURCHASE_STATUS_ICON[order.status]}
          size="sm"
        />
      </View>

      <View className="flex-row items-end justify-between gap-3">
        <View className="flex-1 gap-1">
          <Text variant="caption" tone="subtle" numberOfLines={1}>
            {order.itemCount} item{order.itemCount === 1 ? '' : 's'} ·{' '}
            {formatPaise(order.subtotalPaise)}
          </Text>
          {showProgress ? (
            <Text variant="caption" tone="muted" numberOfLines={1}>
              {receivedSummary(order.totalReceivedQuantity, order.totalOrderedQuantity)}
            </Text>
          ) : null}
        </View>

        <Text variant="caption" tone="subtle">
          {formatDate(order.orderDate)}
        </Text>
      </View>

      {showProgress ? (
        <ReceivingProgress
          received={order.totalReceivedQuantity}
          ordered={order.totalOrderedQuantity}
        />
      ) : null}
    </Pressable>
  );
}

/**
 * Memoised because a FlatList re-renders every visible row whenever the parent
 * re-renders — which, with a search box above it, is on every keystroke.
 */
export const PurchaseCard = memo(PurchaseCardComponent);
