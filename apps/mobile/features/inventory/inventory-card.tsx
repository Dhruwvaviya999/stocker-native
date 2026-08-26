import Ionicons from '@expo/vector-icons/Ionicons';
import { memo } from 'react';
import { Image, Pressable, View } from 'react-native';

import { Badge, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import { StockStateBadge } from './stock-state-badge';
import { LOCATION_LABEL, type Inventory } from './types';

/**
 * Fixed thumbnail box, so a row's height never depends on its image.
 *
 * A list whose rows resize as images load is the worst thing an inventory
 * screen can do — the row under your thumb moves while you are reaching for it,
 * and the quick actions on it act on stock.
 */
const THUMBNAIL_SIZE = 52;
const PLACEHOLDER_ICON_SIZE = 20;

export interface InventoryCardProps {
  position: Inventory;
  onPress: () => void;
}

function InventoryCardComponent({ position, onPress }: InventoryCardProps) {
  const colors = useThemeColors();
  const { product } = position;

  const title = product === null ? 'Unknown item' : product.articleName || product.sku;
  const attributes =
    product === null
      ? []
      : [product.size, product.color].filter(
          (part): part is string => part !== undefined && part !== '',
        );
  const meta =
    product === null
      ? 'This variant is no longer in the catalog'
      : [product.articleNo, product.sku, ...attributes].filter((part) => part !== '').join(' · ');

  const isOut = position.quantity === 0;
  // Attention is the STORED state, not a comparison done here. See
  // `StockStateBadge`.
  const needsAttention = position.stockState !== 'normal';

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={
        needsAttention
          ? `${title}, ${String(position.quantity)} at ${LOCATION_LABEL[position.location]}, ${position.stockState === 'out_of_stock' ? 'out of stock' : 'low stock'}`
          : `${title}, ${String(position.quantity)} at ${LOCATION_LABEL[position.location]}`
      }
      accessibilityHint="Opens this stock position"
      className={cn(
        'min-h-touch-min flex-row items-center gap-3 border-b border-border px-gutter py-3',
        'active:bg-surface-secondary',
      )}
    >
      {product?.imageUrl !== undefined && product.imageUrl !== '' ? (
        <Image
          source={{ uri: product.imageUrl }}
          resizeMode="cover"
          style={{ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE, borderRadius: 8 }}
          className="bg-surface-secondary"
        />
      ) : (
        <View
          style={{ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE }}
          className="items-center justify-center rounded-lg bg-surface-secondary"
        >
          <Ionicons name="cube-outline" size={PLACEHOLDER_ICON_SIZE} color={colors.subtle} />
        </View>
      )}

      <View className="flex-1 gap-0.5">
        <Text variant="body" weight="semibold" numberOfLines={1}>
          {title}
        </Text>
        <Text variant="caption" tone="subtle" numberOfLines={1}>
          {meta}
        </Text>
        <View className="mt-1 flex-row flex-wrap items-center gap-1.5">
          <Badge label={LOCATION_LABEL[position.location]} tone="neutral" />
          {/*
            The reorder point, once one is set. Shown next to the location
            rather than next to the quantity because it is context for the
            number on the right, not a second number to read.
          */}
          {position.reorderPoint !== null ? (
            <Badge
              label={`Reorder at ${String(position.reorderPoint)}`}
              tone="neutral"
              icon="repeat-outline"
            />
          ) : null}
        </View>
      </View>

      <View className="items-end gap-1">
        {/*
          The quantity is the largest thing in the row, because it is the one
          number somebody is scanning the list for. Zero is toned destructive
          rather than hidden — "none at the Shop" is information, and a row that
          looked empty would read as a rendering failure.
        */}
        <Text variant="title" weight="semibold" tone={isOut ? 'destructive' : 'default'}>
          {position.quantity}
        </Text>
        {/*
          One badge, from the stored state, replacing the old `quantity === 0`
          check — which could disagree with the server about a position holding
          stock that is nonetheless below its reorder point.
        */}
        <StockStateBadge state={position.stockState} muted={!position.isReorderEnabled} />
      </View>
    </Pressable>
  );
}

/**
 * Memoised because a FlatList re-renders every visible row whenever the parent
 * re-renders — which, with a search box above it, is on every keystroke.
 */
export const InventoryCard = memo(InventoryCardComponent);
