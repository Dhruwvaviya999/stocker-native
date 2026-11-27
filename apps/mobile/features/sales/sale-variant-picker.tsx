import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';

import { EmptyState, LoadingState } from '@/components/feedback';
import { SearchInput } from '@/components/form';
import { BottomSheet } from '@/components/overlay';
import { Badge, Text } from '@/components/ui';
import { EMPTY_PRODUCT_FILTERS, useProduct, useProductList } from '@/features/catalog';
import type { ProductListItem, ProductVariant } from '@/features/catalog';
import { formatPaise } from '@/lib/format';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { formatVariantLabel, type SizeType } from '@/features/catalog/variant-label';

/** What the picker hands back — everything a new sale line needs. */
export interface PickedSaleVariant {
  variantId: string;
  sku: string;
  articleNo: string;
  articleName: string;
  size?: string;
  color?: string;
  sizeType?: SizeType;
  /** The catalog's SELLING price, used to PREFILL the line. */
  sellingPricePaise: number;
}

export interface SaleVariantPickerProps {
  visible: boolean;
  onClose: () => void;
  onPick: (variant: PickedSaleVariant) => void;
  /** Variant ids already on the sale, shown as unavailable rather than hidden. */
  excludeVariantIds?: readonly string[];
}

/**
 * Picks a product variant to put on a sale.
 *
 * TWO STEPS, deliberately: search products, then choose a variant. A flat list
 * of every variant would repeat the product name once per size and turn a
 * catalog of 200 articles into 1,500 near-identical rows.
 *
 * The search is SERVER-SIDE and matches article number, article name, SKU and
 * barcode — the four things somebody has to hand at a counter. The catalog is
 * never loaded into the device to be filtered here.
 *
 * NO STOCK FIGURES ARE SHOWN. Drafting a sale reserves nothing — that is a
 * deliberate property of Phase 7 — so an "8 in stock" here would be a number
 * that had already moved by the time the goods were fulfilled, and somebody
 * would rely on it. Availability is checked and shown where it is acted on: the
 * fulfilment screen, and the server.
 *
 * INACTIVE VARIANTS ARE NOT SELECTABLE. The server refuses to sell one, so
 * offering it would only produce a rejection after the choice was made.
 */
export function SaleVariantPicker({
  visible,
  onClose,
  onPick,
  excludeVariantIds = [],
}: SaleVariantPickerProps) {
  const colors = useThemeColors();
  const [search, setSearch] = useState('');
  const [productId, setProductId] = useState<string | null>(null);

  const debouncedSearch = useDebouncedValue(search);

  const { products, query } = useProductList({
    ...EMPTY_PRODUCT_FILTERS,
    search: debouncedSearch,
    isActive: true,
  });

  const productQuery = useProduct(productId ?? undefined);

  function close(): void {
    setProductId(null);
    setSearch('');
    onClose();
  }

  function pick(
    product: { articleNo: string; articleName: string },
    variant: ProductVariant,
  ): void {
    const picked: PickedSaleVariant = {
      variantId: variant.id,
      sku: variant.sku,
      articleNo: product.articleNo,
      articleName: product.articleName,
      // The server applies the override, so `effectiveSellingPricePaise` is
      // already the right answer — recomputing `override ?? base` here would be
      // a second place for it to be wrong.
      sellingPricePaise: variant.effectiveSellingPricePaise,
    };
    if (variant.size !== undefined) picked.size = variant.size;
    if (variant.color !== undefined) picked.color = variant.color;
    picked.sizeType = variant.sizeType;

    onPick(picked);
    close();
  }

  /* ---------------------------------------------------------------- */
  /* Step 2: variants of the chosen product                           */
  /* ---------------------------------------------------------------- */

  if (productId !== null) {
    const product = productQuery.data;

    return (
      <BottomSheet visible={visible} onClose={close} title="Select variant">
        <View className="gap-3 pb-2">
          <Pressable
            onPress={() => setProductId(null)}
            accessibilityRole="button"
            accessibilityLabel="Back to products"
            className="min-h-touch-min flex-row items-center gap-1.5 active:opacity-60"
          >
            <Ionicons name="chevron-back" size={18} color={colors.primary} />
            <Text variant="bodySm" tone="primary" weight="medium">
              All products
            </Text>
          </Pressable>

          {productQuery.isPending ? <LoadingState label="Loading variants" size="sm" /> : null}

          {product === undefined ? null : (
            <>
              <Text variant="body" weight="semibold" numberOfLines={1}>
                {product.articleName}
              </Text>

              <FlatList
                data={product.variants.filter((variant) => variant.isActive)}
                keyExtractor={(item) => item.id}
                keyboardShouldPersistTaps="handled"
                style={{ maxHeight: 340 }}
                renderItem={({ item }) => {
                  const already = excludeVariantIds.includes(item.id);
                  const attributes = formatVariantLabel(item);

                  return (
                    <Pressable
                      onPress={() => pick(product, item)}
                      disabled={already}
                      accessibilityRole="button"
                      accessibilityLabel={`${item.sku}${attributes === '' ? '' : `, ${attributes}`}`}
                      accessibilityState={{ disabled: already }}
                      className={cn(
                        'min-h-touch-min flex-row items-center justify-between rounded-md px-3 py-3',
                        already ? 'opacity-40' : 'active:bg-surface-secondary',
                      )}
                    >
                      <View className="flex-1 gap-0.5">
                        <Text variant="body" numberOfLines={1}>
                          {attributes === '' ? item.sku : attributes}
                        </Text>
                        <Text variant="caption" tone="subtle" numberOfLines={1}>
                          {item.sku}
                        </Text>
                      </View>

                      <View className="items-end gap-1">
                        <Text variant="bodySm" tone="muted">
                          {formatPaise(item.effectiveSellingPricePaise)}
                        </Text>
                        {/* Shown greyed rather than removed, so the row does not
                            reflow under a thumb that is already moving. */}
                        {already ? <Badge label="On sale" tone="neutral" /> : null}
                      </View>
                    </Pressable>
                  );
                }}
                ListEmptyComponent={
                  <EmptyState
                    icon="cube-outline"
                    title="No active variants"
                    description="Every variant of this product is inactive."
                  />
                }
              />
            </>
          )}
        </View>
      </BottomSheet>
    );
  }

  /* ---------------------------------------------------------------- */
  /* Step 1: find the product                                         */
  /* ---------------------------------------------------------------- */

  return (
    <BottomSheet visible={visible} onClose={close} title="Add item">
      <View className="gap-3 pb-2">
        <SearchInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search name, article, SKU or barcode"
        />

        {query.isPending ? <LoadingState label="Loading products" size="sm" /> : null}

        {query.isSuccess ? (
          <FlatList
            data={products}
            keyExtractor={(item: ProductListItem) => item.id}
            keyboardShouldPersistTaps="handled"
            style={{ maxHeight: 360 }}
            renderItem={({ item }) => (
              <Pressable
                onPress={() => setProductId(item.id)}
                accessibilityRole="button"
                accessibilityLabel={item.articleName}
                accessibilityHint="Shows this product's variants"
                className="min-h-touch-min flex-row items-center justify-between rounded-md px-3 py-3 active:bg-surface-secondary"
              >
                <View className="flex-1 gap-0.5">
                  <Text variant="body" numberOfLines={1}>
                    {item.articleName}
                  </Text>
                  <Text variant="caption" tone="subtle" numberOfLines={1}>
                    {item.articleNo} · {item.variantCount} variant
                    {item.variantCount === 1 ? '' : 's'}
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.subtle} />
              </Pressable>
            )}
            ListEmptyComponent={
              <EmptyState
                icon="search-outline"
                title={debouncedSearch === '' ? 'No products yet' : 'No matching products'}
                description={
                  debouncedSearch === ''
                    ? 'Add products to the catalog before recording a sale.'
                    : 'Try a different search.'
                }
              />
            }
          />
        ) : null}
      </View>
    </BottomSheet>
  );
}
