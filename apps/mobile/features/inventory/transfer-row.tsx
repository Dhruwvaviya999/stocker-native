import Ionicons from '@expo/vector-icons/Ionicons';
import { memo } from 'react';
import { View } from 'react-native';

import { Text } from '@/components/ui';
import { useThemeColors } from '@/lib/theme';

import { formatMovementTime, productLabel } from './movement-display';
import { transferQuantity, type MovementEntry } from './transfer-grouping';
import { LOCATION_LABEL } from './types';

const ICON_SIZE = 20;

export interface TransferRowProps {
  entry: Extract<MovementEntry, { kind: 'transfer' }>;
  hideProduct?: boolean;
}

/**
 * One transfer, rendered as the single operation it was.
 *
 * ============ WHAT THIS SHOWS THAT TWO ROWS COULD NOT ============
 * The quantity ONCE. Two rows reading "-5" and "+5" invite the reading that ten
 * units were involved; one row saying "5 units · Shop → Godown" says what
 * happened.
 *
 * And both running balances, side by side. That is the thing somebody
 * reconciling actually wants — where each end stood before and after — and it
 * is only assemblable when the two legs are in front of you.
 *
 * The underlying movements are untouched: this is a view over the pair, and
 * both entries are still in the ledger with their own before/after figures.
 * ================================================================
 */
function TransferRowComponent({ entry, hideProduct = false }: TransferRowProps) {
  const colors = useThemeColors();
  const quantity = transferQuantity(entry);

  const from = LOCATION_LABEL[entry.out.location];
  const to = LOCATION_LABEL[entry.into.location];

  return (
    <View className="flex-row items-start gap-3 border-b border-border px-gutter py-3">
      <View className="mt-0.5">
        {/*
          Neutral `info`, not green or red. A transfer changes no total —
          colouring it as a gain or a loss would be the screen taking a side
          about an operation that took none.
        */}
        <Ionicons name="swap-horizontal" size={ICON_SIZE} color={colors.info} />
      </View>

      <View className="flex-1 gap-0.5">
        <View className="flex-row items-center gap-2">
          <Text variant="body" weight="semibold" numberOfLines={1} className="flex-1">
            Transfer
          </Text>
          <Text variant="body" weight="semibold" tone="info">
            {quantity}
          </Text>
        </View>

        {hideProduct ? null : (
          <Text variant="caption" tone="default" numberOfLines={1}>
            {productLabel(entry.out.product)}
          </Text>
        )}

        <Text variant="caption" tone="subtle" numberOfLines={1}>
          {from} → {to}
        </Text>

        {/*
          Both running balances. `inventoryBefore → inventoryAfter` for each end,
          straight from the two ledger entries — no arithmetic done here, so the
          numbers on screen are the numbers the database recorded.
        */}
        <Text variant="caption" tone="subtle" numberOfLines={1}>
          {from} {entry.out.inventoryBefore} → {entry.out.inventoryAfter} · {to}{' '}
          {entry.into.inventoryBefore} → {entry.into.inventoryAfter}
        </Text>

        <Text variant="caption" tone="subtle" numberOfLines={1}>
          {entry.out.performedBy?.name ?? 'Unknown user'} ·{' '}
          {formatMovementTime(entry.out.createdAt)}
        </Text>

        {entry.out.reason !== undefined && entry.out.reason !== '' ? (
          <Text variant="caption" tone="muted" numberOfLines={2} className="mt-0.5 italic">
            {entry.out.reason}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

export const TransferRow = memo(TransferRowComponent);
