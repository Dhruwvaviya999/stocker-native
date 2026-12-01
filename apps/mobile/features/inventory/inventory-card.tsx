import Ionicons from '@expo/vector-icons/Ionicons';
import { memo } from 'react';
import { Image, View } from 'react-native';

import { Badge, IconButton, Pressable, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { formatVariantLabel } from '@/features/catalog/variant-label';

import { OPERATION_CONFIG } from './operation-config';
import { StockStateBadge } from './stock-state-badge';
import { LOCATION_LABEL, type Inventory, type InventoryProduct } from './types';

/**
 * Fixed thumbnail box, so a row's height never depends on its image.
 *
 * A list whose rows resize as images load is the worst thing an inventory
 * screen can do — the row under your thumb moves while you are reaching for it,
 * and the quick actions on it act on stock.
 */
const THUMBNAIL_SIZE = 52;
const PLACEHOLDER_ICON_SIZE = 20;

/**
 * The variant, for a screen reader: "size 9, Black, BIG".
 *
 * A position is one variant at one location, so without it sizes 8, 9 and 10
 * of one article at the Shop would all announce the same name and offer
 * identical buttons. Commas, not the visual " · ", which screen readers read
 * out as punctuation or run together. The same parts as `formatVariantLabel`:
 * the size type only beside a size or colour, and the SKU when there is
 * neither.
 */
function spokenVariant(product: InventoryProduct): string {
  const size = product.size?.trim() ?? '';
  const color = product.color?.trim() ?? '';
  const parts = [size === '' ? '' : `size ${size}`, color].filter((part) => part !== '');
  return parts.length === 0 ? product.sku : [...parts, product.sizeType].join(', ');
}

export interface InventoryCardProps {
  position: Inventory;
  onPress: () => void;
  /** Supplying either turns on the quick actions beside the quantity. */
  onStockIn?: () => void;
  onStockOut?: () => void;
}

function InventoryCardComponent({ position, onPress, onStockIn, onStockOut }: InventoryCardProps) {
  const colors = useThemeColors();
  const { product } = position;

  const title = product === null ? 'Unknown item' : product.articleName || product.sku;
  const attributes = product === null ? '' : formatVariantLabel(product);
  const meta =
    product === null
      ? 'This variant is no longer in the catalog'
      : [product.articleNo, product.sku, attributes].filter((part) => part !== '').join(' · ');

  // What the row and its actions are called out loud: the article and the
  // variant. A title that already IS the SKU is not followed by it again.
  const variantName = product === null ? '' : spokenVariant(product);
  const spokenName =
    variantName === '' || variantName === title ? title : `${title}, ${variantName}`;

  const isOut = position.quantity === 0;
  // Attention is the STORED state, not a comparison done here. See
  // `StockStateBadge`.
  const needsAttention = position.stockState !== 'NORMAL';

  // A row for a variant that has left the catalog has nothing to book stock
  // against, so it never offers to.
  const hasActions = product !== null && (onStockIn !== undefined || onStockOut !== undefined);

  const row = (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={
        needsAttention
          ? `${spokenName}, ${String(position.quantity)} at ${LOCATION_LABEL[position.location]}, ${position.stockState === 'OUT_OF_STOCK' ? 'out of stock' : 'low stock'}`
          : `${spokenName}, ${String(position.quantity)} at ${LOCATION_LABEL[position.location]}`
      }
      accessibilityHint="Opens this stock position"
      className={cn(
        'min-h-touch-min flex-row items-center gap-3 py-3',
        // Beside the actions, the row gives its right gutter to their column
        // (this 4px and the column's 8px make the 12px gap before them), and
        // the divider moves to the line that holds both.
        hasActions ? 'flex-1 pl-gutter pr-[4px]' : 'border-b border-border px-gutter',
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
          className="items-center justify-center rounded-sm bg-surface-secondary"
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
          <Badge label={LOCATION_LABEL[position.location]} tone="info" />
          {/*
            The reorder point, once one is set. Shown next to the location
            rather than next to the quantity because it is context for the
            number on the right, not a second number to read.
          */}
          {position.reorderPoint !== null ? (
            <Badge
              label={`Min ${String(position.reorderPoint)}`}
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

  if (!hasActions) return row;

  /*
   * The actions are SIBLINGS of the row, not inside it. A button nested in an
   * accessible Pressable is merged into the row's label and cannot be reached
   * with a screen reader — the row would announce "Nike Air Max, size 9,
   * Black, BIG, 23 at Shop" and the two buttons would not exist.
   *
   * Each button names the item and its variant in its accessibility label,
   * because a list of twenty identical "Stock in" buttons is unusable by ear.
   *
   * A + over a −, beside the quantity rather than in a strip under the row:
   * IconButton's `xs`, a 28px circle with 8px of slop on every edge, so each is
   * a 44pt touch target on iOS and Android (react-native-web ignores hitSlop,
   * so there it is the drawn 28px). The 16px between them is both slops, so the
   * two touch areas meet without overlapping, and the column's 8px padding
   * holds the outer slop, so the target never depends on a touch reaching past
   * the column's bounds. Stacked, the pair needs 88pt, about what the row's three
   * lines already take, so the actions add almost nothing to its height.
   */
  return (
    <View className="flex-row border-b border-border">
      {row}
      <View className="justify-center gap-[16px] py-[8px] pl-[8px] pr-gutter">
        {onStockIn === undefined ? null : (
          <IconButton
            icon="add"
            variant="outline"
            size="xs"
            accessibilityLabel={`${OPERATION_CONFIG['stock-in'].title}, ${spokenName} at ${LOCATION_LABEL[position.location]}`}
            onPress={onStockIn}
          />
        )}
        {onStockOut === undefined ? null : (
          <IconButton
            icon="remove"
            variant="outline"
            size="xs"
            accessibilityLabel={`${OPERATION_CONFIG['stock-out'].title}, ${spokenName} at ${LOCATION_LABEL[position.location]}`}
            onPress={onStockOut}
          />
        )}
      </View>
    </View>
  );
}

/**
 * Memoised because a FlatList re-renders every visible row whenever the parent
 * re-renders — which, with a search box above it, is on every keystroke.
 */
export const InventoryCard = memo(InventoryCardComponent);
