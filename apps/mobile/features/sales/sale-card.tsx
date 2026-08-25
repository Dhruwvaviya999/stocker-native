import { memo } from 'react';
import { Pressable, View } from 'react-native';

import { Badge, Text } from '@/components/ui';
import { formatPaise } from '@/features/catalog/money';
import { cn } from '@/lib/cn';

import {
  customerLabel,
  formatDate,
  SALE_STATUS_ICON,
  SALE_STATUS_LABEL,
  SALE_STATUS_TONE,
} from './sale-status';
import type { SaleListItem } from './types';

export interface SaleCardProps {
  sale: SaleListItem;
  onPress: () => void;
}

function SaleCardComponent({ sale, onPress }: SaleCardProps) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${sale.salesOrderNumber}, ${SALE_STATUS_LABEL[sale.status]}`}
      accessibilityHint="Opens this sale"
      className={cn(
        'min-h-touch-min gap-3 border-b border-border px-gutter py-4',
        'active:bg-surface-secondary',
      )}
    >
      <View className="flex-row items-start gap-3">
        <View className="flex-1 gap-0.5">
          {/* The number first and largest: it is what somebody has written on a
              slip and is holding while they look for this row. */}
          <Text variant="body" weight="semibold" numberOfLines={1}>
            {sale.salesOrderNumber}
          </Text>
          <Text
            variant="bodySm"
            // A walk-in is a real case, not missing data — so it is muted
            // further rather than shown as an absence.
            tone={sale.customer === null ? 'subtle' : 'muted'}
            numberOfLines={1}
          >
            {customerLabel(sale.customer)}
          </Text>
        </View>

        <Badge
          label={SALE_STATUS_LABEL[sale.status]}
          tone={SALE_STATUS_TONE[sale.status]}
          icon={SALE_STATUS_ICON[sale.status]}
          size="sm"
        />
      </View>

      <View className="flex-row items-end justify-between gap-3">
        <Text variant="caption" tone="subtle" numberOfLines={1} className="flex-1">
          {sale.itemCount} item{sale.itemCount === 1 ? '' : 's'} · {sale.totalQuantity} unit
          {sale.totalQuantity === 1 ? '' : 's'}
        </Text>

        <View className="items-end">
          <Text variant="bodySm" weight="semibold">
            {formatPaise(sale.subtotalPaise)}
          </Text>
          <Text variant="caption" tone="subtle">
            {formatDate(sale.orderDate)}
          </Text>
        </View>
      </View>
    </Pressable>
  );
}

/**
 * Memoised because a FlatList re-renders every visible row whenever the parent
 * re-renders — which, with a search box above it, is on every keystroke.
 */
export const SaleCard = memo(SaleCardComponent);
