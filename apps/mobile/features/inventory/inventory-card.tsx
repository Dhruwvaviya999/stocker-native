import Ionicons from '@expo/vector-icons/Ionicons';
import { memo } from 'react';
import { Image, Pressable, View } from 'react-native';

import { Badge, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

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

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${String(position.quantity)} at ${LOCATION_LABEL[position.location]}`}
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
        <Badge label={LOCATION_LABEL[position.location]} tone="neutral" className="mt-1" />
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
        {isOut ? <Badge label="Out of stock" tone="destructive" /> : null}
      </View>
    </Pressable>
  );
}

/**
 * Memoised because a FlatList re-renders every visible row whenever the parent
 * re-renders — which, with a search box above it, is on every keystroke.
 */
export const InventoryCard = memo(InventoryCardComponent);
