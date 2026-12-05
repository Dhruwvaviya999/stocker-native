import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Image, ScrollView, View } from 'react-native';

import { EmptyState, ErrorState, LoadingState, useToast } from '@/components/feedback';
import { ConfirmDialog } from '@/components/overlay';
import { Header, Screen } from '@/components/layout';
import { Badge, Button, Card, Divider, Pressable, Text } from '@/components/ui';
import {
  formatPaise,
  PRODUCT_UNIT_LABEL,
  useDeactivateVariant,
  useProduct,
  useSaveVariant,
  useSetProductStatus,
  VariantEditor,
  type ProductVariant,
  type VariantDraft,
} from '@/features/catalog';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { useHasPermission } from '@/store/company-store';
import { formatVariantLabel } from '@/features/catalog/variant-label';

const IMAGE_SIZE = 120;
const PLACEHOLDER_ICON_SIZE = 32;

const UPDATE_PRODUCT = 'product:update';
const DELETE_PRODUCT = 'product:delete';
/** Opening stock records counts, so it takes the adjustment permission. */
const ADJUST_STOCK = 'inventory:adjust';

interface DetailRowProps {
  label: string;
  value: string;
  divided: boolean;
}

function DetailRow({ label, value, divided }: DetailRowProps) {
  return (
    <View
      className={cn(
        'flex-row items-start justify-between gap-4 px-4 py-3',
        divided && 'border-t border-border',
      )}
    >
      <Text variant="bodySm" tone="muted">
        {label}
      </Text>
      <Text variant="bodySm" weight="medium" className="flex-1 text-right" selectable>
        {value}
      </Text>
    </View>
  );
}

interface VariantRowProps {
  variant: ProductVariant;
  divided: boolean;
  canEdit: boolean;
  onPress: () => void;
}

function VariantRow({ variant, divided, canEdit, onPress }: VariantRowProps) {
  const colors = useThemeColors();

  const attributes = formatVariantLabel(variant);

  return (
    <Pressable
      onPress={onPress}
      disabled={!canEdit}
      accessibilityRole={canEdit ? 'button' : 'text'}
      accessibilityLabel={`Variant ${variant.sku}`}
      accessibilityHint={canEdit ? 'Opens the variant editor' : undefined}
      className={cn(
        'min-h-touch-min flex-row items-center gap-3 px-4 py-3',
        canEdit && 'active:bg-surface-secondary',
        divided && 'border-t border-border',
        !variant.isActive && 'opacity-60',
      )}
    >
      <View className="flex-1 gap-0.5">
        <Text variant="body" weight="medium" numberOfLines={1}>
          {attributes.length > 0 ? attributes : variant.sku}
        </Text>
        <Text variant="caption" tone="subtle" numberOfLines={1} selectable>
          {variant.sku}
          {variant.barcode === undefined ? '' : ` · ${variant.barcode}`}
        </Text>
      </View>

      <View className="items-end gap-1">
        <Text variant="bodySm" weight="semibold">
          {formatPaise(variant.effectiveSellingPricePaise)}
        </Text>
        {variant.isActive ? null : <Badge label="Inactive" tone="neutral" />}
      </View>

      {canEdit ? (
        <Ionicons name="chevron-forward" size={18} color={colors.subtle} />
      ) : null}
    </Pressable>
  );
}

/**
 * One product, in full.
 *
 * Shows NO stock figure of any kind — Phase 5 owns inventory, and a catalog
 * screen that displayed a quantity would be inventing one.
 */
export default function ProductDetailScreen() {
  const router = useRouter();
  const toast = useToast();
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useThemeColors();

  const canEdit = useHasPermission(UPDATE_PRODUCT);
  const canDelete = useHasPermission(DELETE_PRODUCT);
  const canAdjustStock = useHasPermission(ADJUST_STOCK);

  const product = useProduct(id);
  const setStatus = useSetProductStatus();
  const saveVariant = useSaveVariant();
  const deactivateVariant = useDeactivateVariant();

  const [editorOpen, setEditorOpen] = useState(false);
  const [confirmingDeactivate, setConfirmingDeactivate] = useState(false);
  const [editingVariant, setEditingVariant] = useState<ProductVariant | null>(null);

  const openVariant = (variant: ProductVariant | null): void => {
    setEditingVariant(variant);
    setEditorOpen(true);
  };

  const handleSaveVariant = (draft: VariantDraft): void => {
    if (id === undefined) return;
    saveVariant.mutate(
      { ...draft, productId: id, ...(draft.id === undefined ? {} : { variantId: draft.id }) },
      {
        onSuccess: () => {
          setEditorOpen(false);
          toast.success(draft.id === undefined ? 'Variant added' : 'Variant updated');
        },
      },
    );
  };

  if (product.isPending) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <Header title="Product" onBack={() => router.back()} />
        <LoadingState label="Loading product" />
      </Screen>
    );
  }

  if (product.isError || product.data === undefined) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <Header title="Product" onBack={() => router.back()} />
        <ErrorState
          title="Couldn't load this product"
          onRetry={() => {
            void product.refetch();
          }}
        />
      </Screen>
    );
  }

  const item = product.data;
  const activeVariants = item.variants.filter((variant) => variant.isActive).length;

  return (
    <Screen scroll padded edges={['top', 'bottom']}>
      <Header
        title={item.articleName}
        subtitle={item.articleNo}
        onBack={() => router.back()}
        right={
          canEdit ? (
            <Button
              label="Edit"
              size="sm"
              variant="outline"
              onPress={() => router.push({ pathname: '/products/edit/[id]', params: { id: item.id } })}
              accessibilityHint="Opens the product edit form"
            />
          ) : undefined
        }
      />

      <View className="gap-6 pb-6">
        {item.isActive ? null : (
          <View className="rounded-md bg-surface-secondary px-4 py-3">
            <Text variant="bodySm" tone="muted">
              Inactive: no new sales or purchases.
            </Text>
          </View>
        )}

        {item.images.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} className="-mx-gutter">
            <View className="flex-row gap-3 px-gutter">
              {item.images.map((image) => (
                <Image
                  key={image.url}
                  source={{ uri: image.url }}
                  resizeMode="cover"
                  accessibilityLabel={image.alt ?? item.articleName}
                  style={{ width: IMAGE_SIZE, height: IMAGE_SIZE, borderRadius: 12 }}
                  className="bg-surface-secondary"
                />
              ))}
            </View>
          </ScrollView>
        ) : (
          <View
            style={{ height: IMAGE_SIZE }}
            className="items-center justify-center rounded-md bg-surface-secondary"
          >
            <Ionicons name="image-outline" size={PLACEHOLDER_ICON_SIZE} color={colors.subtle} />
            <Text variant="caption" tone="subtle" className="mt-2">
              No images
            </Text>
          </View>
        )}

        {item.description === undefined ? null : (
          <Text variant="body" tone="muted">
            {item.description}
          </Text>
        )}

        <View className="gap-3">
          <Text variant="label" tone="muted" weight="semibold" className="uppercase">
            Details
          </Text>
          <Card variant="outlined" padding="none" className="overflow-hidden">
            <DetailRow label="Article number" value={item.articleNo} divided={false} />
            <DetailRow label="Brand" value={item.brand?.name ?? '—'} divided />
            <DetailRow label="Category" value={item.category?.name ?? '—'} divided />
            <DetailRow label="Unit" value={PRODUCT_UNIT_LABEL[item.unit]} divided />
            <DetailRow label="Status" value={item.isActive ? 'Active' : 'Inactive'} divided />
          </Card>
        </View>

        <View className="gap-3">
          <Text variant="label" tone="muted" weight="semibold" className="uppercase">
            Pricing
          </Text>
          <Card variant="outlined" padding="none" className="overflow-hidden">
            <DetailRow
              label="Purchase price"
              value={formatPaise(item.basePurchasePricePaise)}
              divided={false}
            />
            <DetailRow
              label="Selling price"
              value={formatPaise(item.baseSellingPricePaise)}
              divided
            />
          </Card>
        </View>

        <View className="gap-3">
          <View className="flex-row items-center justify-between">
            <Text variant="label" tone="muted" weight="semibold" className="uppercase">
              Variants
            </Text>
            <Text variant="caption" tone="subtle">
              {activeVariants} active of {item.variants.length}
            </Text>
          </View>

          {item.variants.length === 0 ? (
            <EmptyState
              icon="layers-outline"
              title="No variants"
              {...(canEdit ? { actionLabel: 'Add variant', onAction: () => openVariant(null) } : {})}
            />
          ) : (
            <>
              <Card variant="outlined" padding="none" className="overflow-hidden">
                {item.variants.map((variant, index) => (
                  <VariantRow
                    key={variant.id}
                    variant={variant}
                    divided={index > 0}
                    canEdit={canEdit}
                    onPress={() => openVariant(variant)}
                  />
                ))}
              </Card>
              {canEdit ? (
                <Button
                  label="Add variant"
                  variant="outline"
                  fullWidth
                  leftIcon="add"
                  onPress={() => openVariant(null)}
                />
              ) : null}
              {/*
                Stock that was on the shelves before the app was. Not a stock
                figure: the count is entered on its own screen, which shows
                what each position already holds.
              */}
              {canAdjustStock && item.isActive && activeVariants > 0 ? (
                <Button
                  label="Opening stock"
                  variant="secondary"
                  fullWidth
                  leftIcon="file-tray-full-outline"
                  onPress={() =>
                    router.push({ pathname: '/inventory/opening-stock', params: { productId: item.id } })
                  }
                  accessibilityHint="Enter the stock already at Shop and Godown, without a supplier"
                />
              ) : null}
            </>
          )}
        </View>

        {canDelete ? (
          <>
            <Divider />
            <View className="gap-2">
              <Button
                label={item.isActive ? 'Deactivate product' : 'Reactivate product'}
                variant={item.isActive ? 'destructive' : 'outline'}
                fullWidth
                leftIcon={item.isActive ? 'archive-outline' : 'refresh-outline'}
                loading={setStatus.isPending}
                onPress={() => {
                  // Reactivating goes straight through; only the removal asks.
                  if (item.isActive) setConfirmingDeactivate(true);
                  else
                    setStatus.mutate(
                      { id: item.id, isActive: true },
                      { onSuccess: () => { toast.success('Product reactivated'); } },
                    );
                }}
                accessibilityHint={
                  item.isActive
                    ? 'Removes the product from sale. It stays in the catalog and in past records.'
                    : 'Puts the product back on sale.'
                }
              />
              {setStatus.errorMessage === null ? null : (
                <Text variant="caption" tone="destructive" accessibilityRole="alert">
                  {setStatus.errorMessage}
                </Text>
              )}
            </View>
          </>
        ) : null}
      </View>

      <VariantEditor
        visible={editorOpen}
        variant={editingVariant}
        onClose={() => setEditorOpen(false)}
        onSave={handleSaveVariant}
        // A retired variant's colour is not offered again.
        productVariants={item.variants.filter((variant) => variant.isActive)}
        // Offered only for a saved, still-active variant, and only to someone
        // who may delete. Reactivating happens through the normal save.
        {...(editingVariant !== null && editingVariant.isActive && canDelete && id !== undefined
          ? {
              onDeactivate: () =>
                deactivateVariant.mutate(
                  { productId: id, variantId: editingVariant.id },
                  {
                    onSuccess: () => {
                      setEditorOpen(false);
                      toast.success('Variant deactivated');
                    },
                  },
                ),
            }
          : {})}
        saving={saveVariant.isPending}
        deactivating={deactivateVariant.isPending}
        errorMessage={saveVariant.errorMessage ?? deactivateVariant.errorMessage}
      />

      {/*
        Deactivating a product hides every one of its variants from sale at
        once, which is the part that surprises people — so the description says
        so rather than describing the product.
      */}
      <ConfirmDialog
        visible={confirmingDeactivate}
        title="Deactivate this product?"
        description={`${item.articleName} and all its variants stop appearing in sales and purchases. It stays in the catalog and on every past record, and can be reactivated at any time.`}
        confirmLabel="Deactivate"
        cancelLabel="Keep active"
        loading={setStatus.isPending}
        onCancel={() => { setConfirmingDeactivate(false); }}
        onConfirm={() => {
          setStatus.mutate(
            { id: item.id, isActive: false },
            {
              onSuccess: () => { toast.success('Product deactivated'); },
              onSettled: () => { setConfirmingDeactivate(false); },
            },
          );
        }}
      />
    </Screen>
  );
}
