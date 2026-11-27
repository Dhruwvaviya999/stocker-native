import Ionicons from '@expo/vector-icons/Ionicons';
import { memo } from 'react';
import { View } from 'react-native';

import { Text } from '@/components/ui';
import { useThemeColors } from '@/lib/theme';

import { formatMovementTime, productLabel, productSubLabel } from './movement-display';
import { LOCATION_LABEL, type StockTransfer } from './types';

const ICON_SIZE = 20;

export interface TransferRecordRowProps {
  transfer: StockTransfer;
  hideProduct?: boolean;
}

/**
 * One transfer record: its number, what moved, how many, which way, who, when.
 *
 * The number leads because it is what a person quotes ("TR-2026-000012 never
 * reached the shop"). Neutral colour, like the ledger's transfer row: a
 * transfer changes no total.
 */
function TransferRecordRowComponent({ transfer, hideProduct = false }: TransferRecordRowProps) {
  const colors = useThemeColors();
  const subLabel = productSubLabel(transfer.product);

  return (
    <View
      className="flex-row items-start gap-3 border-b border-border px-gutter py-3"
      accessible
      accessibilityLabel={
        `Transfer ${transfer.transferNumber}, ${String(transfer.quantity)} from ` +
        `${LOCATION_LABEL[transfer.fromLocation]} to ${LOCATION_LABEL[transfer.toLocation]}`
      }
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
            {transfer.quantity}
          </Text>
        </View>

        {hideProduct ? null : (
          <>
            <Text variant="caption" tone="default" numberOfLines={1}>
              {productLabel(transfer.product)}
            </Text>
            {subLabel === '' ? null : (
              <Text variant="caption" tone="subtle" numberOfLines={1}>
                {subLabel}
              </Text>
            )}
          </>
        )}

        <Text variant="caption" tone="subtle" numberOfLines={1}>
          {LOCATION_LABEL[transfer.fromLocation]} → {LOCATION_LABEL[transfer.toLocation]}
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
    </View>
  );
}

export const TransferRecordRow = memo(TransferRecordRowComponent);
