import Ionicons from '@expo/vector-icons/Ionicons';
import { memo } from 'react';
import { View } from 'react-native';

import { Text } from '@/components/ui';
import { useThemeColors } from '@/lib/theme';

import {
  formatDelta,
  formatMovementTime,
  MOVEMENT_TYPE_ICON,
  MOVEMENT_TYPE_LABEL,
  movementDirection,
  movementLocationLabel,
  productLabel,
} from './movement-display';
import type { Movement } from './types';

const ICON_SIZE = 20;

export interface MovementRowProps {
  movement: Movement;
  /**
   * Hides the item line. Set on a detail screen, which is already scoped to one
   * variant and would otherwise repeat its own title on every row.
   */
  hideProduct?: boolean;
}

function MovementRowComponent({ movement, hideProduct = false }: MovementRowProps) {
  const colors = useThemeColors();
  const direction = movementDirection(movement);

  // Direction, not type: the colour answers "did this position go up or down",
  // which is what somebody scanning a history is asking. See `movement-display`.
  const ink =
    direction === 'in' ? colors.success : direction === 'out' ? colors.destructive : colors.muted;
  const tone = direction === 'in' ? 'success' : direction === 'out' ? 'destructive' : 'muted';

  return (
    <View className="flex-row items-start gap-3 border-b border-border px-gutter py-3">
      <View className="mt-0.5">
        <Ionicons name={MOVEMENT_TYPE_ICON[movement.type]} size={ICON_SIZE} color={ink} />
      </View>

      <View className="flex-1 gap-0.5">
        <View className="flex-row items-center gap-2">
          <Text variant="body" weight="semibold" numberOfLines={1} className="flex-1">
            {MOVEMENT_TYPE_LABEL[movement.type]}
          </Text>
          <Text variant="body" weight="semibold" tone={tone}>
            {formatDelta(movement)}
          </Text>
        </View>

        {hideProduct ? null : (
          <Text variant="caption" tone="default" numberOfLines={1}>
            {productLabel(movement.product)}
          </Text>
        )}

        <Text variant="caption" tone="subtle" numberOfLines={1}>
          {movementLocationLabel(movement)} · {movement.inventoryBefore} → {movement.inventoryAfter}
        </Text>

        {/*
          Who and when, on their own line. This is an audit trail: the actor is
          the field an investigation starts from, and omitting it to save a row
          would make the history pretty and useless.
        */}
        <Text variant="caption" tone="subtle" numberOfLines={1}>
          {movement.performedBy?.name ?? 'Unknown user'} ·{' '}
          {formatMovementTime(movement.createdAt)}
        </Text>

        {movement.reason !== undefined && movement.reason !== '' ? (
          <Text variant="caption" tone="muted" numberOfLines={2} className="mt-0.5 italic">
            {movement.reason}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

export const MovementRow = memo(MovementRowComponent);
