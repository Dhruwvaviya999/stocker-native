import Ionicons from '@expo/vector-icons/Ionicons';
import { memo } from 'react';
import { View } from 'react-native';

import { Pressable, Text } from '@/components/ui';
import { useThemeColors } from '@/lib/theme';

import { formatMovementTime, productSubLabel } from './movement-display';
import { itemCountLabel, transferContentsSummary } from './transfer-display';
import { LOCATION_LABEL, type StockTransfer } from './types';

const ICON_SIZE = 20;

export interface TransferRecordRowProps {
  transfer: StockTransfer;
  /** Opens the transfer. Absent, the row is not pressable. */
  onPress?: (transfer: StockTransfer) => void;
}

/**
 * One transfer record: its number, what moved, how many, which way, who, when.
 *
 * The number leads because it is what a person quotes ("TR-2026-000012 never
 * reached the shop"). Neutral colour, like the ledger's transfer row: a
 * transfer changes no total.
 */
function TransferRecordRowComponent({ transfer, onPress }: TransferRecordRowProps) {
  const colors = useThemeColors();
  const from = LOCATION_LABEL[transfer.fromLocation];
  const to = LOCATION_LABEL[transfer.toLocation];
  const single = transfer.lines.length === 1 ? transfer.lines[0] : undefined;
  const subLabel = single === undefined ? '' : productSubLabel(single.product);

  return (
    <Pressable
      onPress={onPress === undefined ? undefined : () => onPress(transfer)}
      disabled={onPress === undefined}
      accessibilityRole={onPress === undefined ? undefined : 'button'}
      // What moved, which way, who and when, in one sentence: a screen reader
      // reads this label instead of the text inside, so what it leaves out is
      // not heard at all.
      accessibilityLabel={
        `Transfer ${transfer.transferNumber}, ${String(transfer.totalQuantity)} units, ` +
        `${transferContentsSummary(transfer)}, from ${from} to ${to}, ` +
        `by ${transfer.transferredBy?.name ?? 'Unknown user'}, ${formatMovementTime(transfer.createdAt)}`
      }
      className="flex-row items-start gap-3 border-b border-border px-gutter py-3 active:bg-surface-secondary"
    >
      <View className="mt-0.5">
        <Ionicons name="swap-horizontal" size={ICON_SIZE} color={colors.primary} />
      </View>

      <View className="flex-1 gap-0.5">
        <View className="flex-row items-center gap-2">
          <Text variant="body" weight="semibold" numberOfLines={1} className="flex-1">
            {transfer.transferNumber}
          </Text>
          <Text variant="body" weight="semibold" tone="primary">
            {transfer.totalQuantity}
          </Text>
        </View>

        <Text variant="caption" tone="default" numberOfLines={2}>
          {transferContentsSummary(transfer)}
        </Text>
        {subLabel === '' ? null : (
          <Text variant="caption" tone="subtle" numberOfLines={1}>
            {subLabel}
          </Text>
        )}

        <Text variant="caption" tone="subtle" numberOfLines={1}>
          {single === undefined
            ? `${from} → ${to} · ${itemCountLabel(transfer.lines.length)}`
            : `${from} → ${to}`}
        </Text>

        <Text variant="caption" tone="subtle" numberOfLines={1}>
          {transfer.transferredBy?.name ?? 'Unknown user'} · {formatMovementTime(transfer.createdAt)}
        </Text>

        {transfer.reason !== undefined && transfer.reason !== '' ? (
          <Text variant="caption" tone="muted" numberOfLines={2} className="mt-0.5 italic">
            {transfer.reason}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

export const TransferRecordRow = memo(TransferRecordRowComponent);
