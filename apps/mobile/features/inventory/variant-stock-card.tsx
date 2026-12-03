import { Fragment } from 'react';
import { View } from 'react-native';

import { Card, Divider, Pressable, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { formatQuantity } from '@/lib/format';

import { StockStateBadge } from './stock-state-badge';
import { LOCATION_LABEL, type Inventory } from './types';

/**
 * Every unit of one variant, wherever it is.
 *
 * ============ WHY A TOTAL IS WORTH SHOWING ============
 * A position screen answers "how many are at the Shop?". The question that
 * follows, every time, is "and are there more out the back?" — and without an
 * answer somebody either walks to the Godown to look or reorders stock they
 * already own.
 *
 * ============ WHY THIS IS NOT A NEW CALCULATION ============
 * It sums the authoritative positions the server returned, and nothing else.
 * There is no cached total, no denormalised field, and no second definition of
 * "how much stock exists" that could drift from the one the ledger explains.
 * Each row shows the state the SERVER derived for that position, so a Godown
 * holding forty that is nonetheless below its own reorder point still reads as
 * low here.
 * =====================================================
 */

export interface VariantStockCardProps {
  positions: readonly Inventory[];
  /** Rendered with emphasis — usually the position the screen is about. */
  highlightId?: string;
  /** Tapping a row opens that position. Omitted on a screen that IS a position. */
  onSelect?: (position: Inventory) => void;
}

export function totalUnits(positions: readonly Inventory[]): number {
  return positions.reduce((sum, position) => sum + position.quantity, 0);
}

export function VariantStockCard({ positions, highlightId, onSelect }: VariantStockCardProps) {
  if (positions.length === 0) return null;

  const total = totalUnits(positions);

  return (
    <Card padding="md" className="gap-2">
      <Text variant="label" weight="semibold" tone="muted">
        ALL LOCATIONS
      </Text>

      {positions.map((position, index) => {
        const isCurrent = position.id === highlightId;

        const row = (
          <View className="min-h-touch-min flex-row items-center justify-between gap-3 py-1">
            <View className="flex-1 flex-row items-center gap-2">
              <Text
                variant="body"
                weight={isCurrent ? 'semibold' : 'regular'}
                numberOfLines={1}
              >
                {LOCATION_LABEL[position.location]}
              </Text>
              <StockStateBadge
                state={position.stockState}
                muted={!position.isReorderEnabled}
              />
            </View>
            <Text variant="body" weight={isCurrent ? 'semibold' : 'medium'}>
              {position.quantity}
            </Text>
          </View>
        );

        return (
          <Fragment key={position.id}>
            {index === 0 ? null : <Divider />}
            {onSelect === undefined || isCurrent ? (
              row
            ) : (
              <Pressable
                onPress={() => { onSelect(position); }}
                accessibilityRole="button"
                accessibilityLabel={`${LOCATION_LABEL[position.location]}, ${formatQuantity(position.quantity)}`}
                accessibilityHint="Opens this stock position"
                className={cn('active:opacity-60')}
              >
                {row}
              </Pressable>
            )}
          </Fragment>
        );
      })}

      <Divider />

      <View className="flex-row items-center justify-between py-1">
        <Text variant="body" weight="semibold" tone="muted">
          Total
        </Text>
        <Text variant="title" weight="semibold">
          {total}
        </Text>
      </View>
    </Card>
  );
}
