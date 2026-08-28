import Ionicons from '@expo/vector-icons/Ionicons';
import { memo } from 'react';
import { Image, Pressable, View } from 'react-native';

import { Badge, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import { formatPaise } from '@/lib/format';
import type { ProductListItem } from './types';

/**
 * Fixed thumbnail box, so a row's height never depends on its image.
 *
 * A list whose rows resize as images load is the single worst thing a catalog
 * can do on a phone — the content under your thumb moves while you are reaching
 * for it.
 */
const THUMBNAIL_SIZE = 56;
const PLACEHOLDER_ICON_SIZE = 22;

export interface ProductCardProps {
  product: ProductListItem;
  onPress: () => void;
}

function ProductCardComponent({ product, onPress }: ProductCardProps) {
  const colors = useThemeColors();

  const meta = [product.brand?.name, product.category?.name]
    .filter((part): part is string => part !== undefined && part.length > 0)
    .join(' · ');

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={product.articleName}
      accessibilityHint={`Opens ${product.articleName}, article ${product.articleNo}`}
      className={cn(
        'min-h-touch-min flex-row items-center gap-3 border-b border-border px-gutter py-3',
        'active:bg-surface-secondary',
        // Inactive products stay visible but visibly retired — they still exist
        // and are still searchable, they are just not on sale.
        !product.isActive && 'opacity-60',
      )}
    >
      {product.primaryImage ? (
        <Image
          source={{ uri: product.primaryImage.url }}
          // `cover` inside a fixed square: a product photo of any aspect ratio
          // fills the box without letterboxing or distorting.
          resizeMode="cover"
          accessibilityLabel={product.primaryImage.alt ?? ''}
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
          {product.articleName}
        </Text>
        <Text variant="caption" tone="subtle" numberOfLines={1}>
          {product.articleNo}
        </Text>
        {meta.length > 0 ? (
          <Text variant="caption" tone="muted" numberOfLines={1}>
            {meta}
          </Text>
        ) : null}
      </View>

      <View className="items-end gap-1">
        <Text variant="body" weight="semibold">
          {formatPaise(product.baseSellingPricePaise)}
        </Text>
        {/* No stock figure here, and there must never be one — Phase 5 owns
            inventory, and a catalog row that guessed at it would be lying. */}
        {product.variantCount > 0 ? (
          <Text variant="caption" tone="subtle">
            {product.variantCount} variant{product.variantCount === 1 ? '' : 's'}
          </Text>
        ) : null}
        {product.isActive ? null : <Badge label="Inactive" tone="neutral" />}
      </View>
    </Pressable>
  );
}

/**
 * Memoised because a FlatList re-renders every visible row whenever the parent
 * re-renders — which, with a search box above it, is on every keystroke.
 * The props are a stable object and a stable callback, so this holds.
 */
export const ProductCard = memo(ProductCardComponent);
