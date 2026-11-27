import Ionicons from '@expo/vector-icons/Ionicons';
import { Controller, useForm } from 'react-hook-form';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { FormField } from '@/components/form';
import { Button, Card, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { zodResolver } from '@/lib/validation';

import { EntityPicker } from './entity-picker';
import { ProductPhotosField } from './product-photos-field';
import { inputToPaise, paiseToInput } from '@/lib/format';
import { formatVariantLabel } from './variant-label';
import { productFormSchema, type ProductFormValues } from './schemas';
import type { ProductInput } from './api';
import { toVariantBody, type VariantInput } from './variant-body';
import {
  PRODUCT_UNIT_LABEL,
  PRODUCT_UNIT_OPTIONS,
  type ProductDetail,
  type ProductUnit,
} from './types';
import { VariantEditor, type VariantDraft } from './variant-editor';

const ERROR_ICON_SIZE = 18;
const CHECK_ICON_SIZE = 18;

/** A variant being assembled before the product exists. */
export interface PendingVariant extends VariantDraft {
  /** Local-only key for the list; the server assigns the real id on save. */
  key: string;
}

export interface ProductFormProps {
  /** Absent when creating. */
  product?: ProductDetail;
  submitting: boolean;
  errorMessage: string | null;
  onSubmit: (input: ProductInput) => void;
}

function InlineError({ message }: { message: string }) {
  const colors = useThemeColors();

  return (
    <View
      accessible
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      className="flex-row items-start gap-2 rounded-lg bg-destructive-subtle px-4 py-3"
    >
      <View className="pt-0.5">
        <Ionicons name="alert-circle-outline" size={ERROR_ICON_SIZE} color={colors.destructive} />
      </View>
      <Text variant="bodySm" tone="destructive" className="flex-1">
        {message}
      </Text>
    </View>
  );
}

interface SectionProps {
  title: string;
  children: React.ReactNode;
}

/** Long forms are unusable on a phone as one column of twelve fields. */
function Section({ title, children }: SectionProps) {
  return (
    <View className="gap-3">
      <Text variant="label" tone="muted" weight="semibold" className="uppercase">
        {title}
      </Text>
      {children}
    </View>
  );
}

interface UnitPickerProps {
  value: ProductUnit;
  onChange: (unit: ProductUnit) => void;
}

function UnitPicker({ value, onChange }: UnitPickerProps) {
  const colors = useThemeColors();

  return (
    <View className="gap-1.5">
      <Text variant="label" tone="muted" weight="medium">
        Unit
        <Text variant="label" tone="destructive" weight="medium">
          {' *'}
        </Text>
      </Text>
      <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup">
        {PRODUCT_UNIT_OPTIONS.map((unit) => {
          const selected = unit === value;
          return (
            <Pressable
              key={unit}
              onPress={() => onChange(unit)}
              accessibilityRole="radio"
              accessibilityLabel={PRODUCT_UNIT_LABEL[unit]}
              accessibilityState={{ selected, checked: selected }}
              className={cn(
                'min-h-touch-min flex-row items-center gap-1.5 rounded-md border px-3 py-2',
                selected ? 'border-primary bg-primary/5' : 'border-border-strong',
                'active:opacity-70',
              )}
            >
              {selected ? (
                <Ionicons name="checkmark" size={CHECK_ICON_SIZE} color={colors.primary} />
              ) : null}
              <Text variant="bodySm" weight={selected ? 'semibold' : 'regular'}>
                {PRODUCT_UNIT_LABEL[unit]}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function toFormValues(product: ProductDetail | undefined): ProductFormValues {
  if (product === undefined) {
    return {
      articleNo: '',
      articleName: '',
      description: '',
      categoryId: '',
      brandId: '',
      unit: 'PIECE',
      images: [],
      purchasePrice: '',
      sellingPrice: '',
    };
  }

  return {
    articleNo: product.articleNo,
    articleName: product.articleName,
    description: product.description ?? '',
    categoryId: product.category?.id ?? '',
    brandId: product.brand?.id ?? '',
    unit: product.unit,
    images: product.images.map((image) => ({ ...image })),
    purchasePrice: paiseToInput(product.basePurchasePricePaise),
    sellingPrice: paiseToInput(product.baseSellingPricePaise),
  };
}

/**
 * Create and edit share one form, because they are the same form.
 *
 * The one real difference is variants. When CREATING they are assembled locally
 * and submitted with the product, so a new article arrives complete. When
 * EDITING they are managed on the detail screen one at a time — replacing the
 * whole set from a form would destroy the stable ids stock records point at.
 */
export function ProductForm({ product, submitting, errorMessage, onSubmit }: ProductFormProps) {
  const colors = useThemeColors();
  const isEditing = product !== undefined;

  const [pendingVariants, setPendingVariants] = useState<PendingVariant[]>([]);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [categoryName, setCategoryName] = useState<string | null>(
    product?.category?.name ?? null,
  );
  const [brandName, setBrandName] = useState<string | null>(product?.brand?.name ?? null);
  const [photosBusy, setPhotosBusy] = useState(false);

  const { control, handleSubmit, formState } = useForm<ProductFormValues>({
    resolver: zodResolver(productFormSchema),
    mode: 'onTouched',
    defaultValues: toFormValues(product),
  });

  const editingVariant =
    editingKey === null
      ? null
      : (pendingVariants.find((variant) => variant.key === editingKey) ?? null);

  const saveVariant = (draft: VariantDraft): void => {
    setPendingVariants((current) => {
      if (editingKey === null) {
        // `Date.now()` alone can collide when two are added in the same
        // millisecond, so the length disambiguates.
        const key = `${String(Date.now())}-${String(current.length)}`;
        return [...current, { ...draft, key }];
      }
      return current.map((variant) =>
        variant.key === editingKey ? { ...draft, key: editingKey } : variant,
      );
    });
    setEditorOpen(false);
  };

  const removeVariant = (key: string): void => {
    // Safe to remove outright: nothing has been saved, so no id exists for
    // anything to reference.
    setPendingVariants((current) => current.filter((variant) => variant.key !== key));
  };

  const submit = handleSubmit((values) => {
    const purchase = inputToPaise(values.purchasePrice);
    const selling = inputToPaise(values.sellingPrice);
    // The schema already proved both parse; this satisfies the type.
    if (purchase === null || selling === null) return;

    const variants: VariantInput[] = pendingVariants.map((variant) => toVariantBody(variant));

    onSubmit({
      articleNo: values.articleNo,
      articleName: values.articleName,
      ...(values.description === '' ? {} : { description: values.description }),
      brand: values.brandId,
      category: values.categoryId,
      basePurchasePricePaise: purchase,
      baseSellingPricePaise: selling,
      unit: values.unit,
      // Sent on every edit: the list replaces the stored one, and the server
      // keeps the storage key of each image it already holds.
      ...(isEditing || values.images.length > 0 ? { images: values.images } : {}),
      ...(isEditing || variants.length === 0 ? {} : { variants }),
    });
  });

  return (
    <View className="gap-6 pb-6">
      {errorMessage === null ? null : <InlineError message={errorMessage} />}

      <Section title="Identity">
        <FormField
          control={control}
          name="articleNo"
          label="Article number"
          required
          hint="Unique within your company. Stored in uppercase."
          placeholder="AIR-1024"
          autoCapitalize="characters"
          autoCorrect={false}
          returnKeyType="next"
        />
        <FormField
          control={control}
          name="articleName"
          label="Product name"
          required
          placeholder="Nike Air Max 90"
          autoCapitalize="words"
          returnKeyType="next"
        />
        <FormField
          control={control}
          name="description"
          label="Description"
          placeholder="Optional"
          multiline
          numberOfLines={3}
          returnKeyType="default"
        />
      </Section>

      <Section title="Photos">
        <Controller
          control={control}
          name="images"
          render={({ field }) => (
            <ProductPhotosField
              value={field.value}
              onChange={field.onChange}
              onBusyChange={setPhotosBusy}
            />
          )}
        />
      </Section>

      <Section title="Classification">
        <Controller
          control={control}
          name="categoryId"
          render={({ field, fieldState }) => (
            <EntityPicker
              kind="category"
              label="Category"
              required
              value={field.value === '' ? null : field.value}
              valueName={categoryName}
              onChange={(id, name) => {
                field.onChange(id);
                setCategoryName(name);
              }}
              {...(fieldState.error?.message === undefined
                ? {}
                : { error: fieldState.error.message })}
            />
          )}
        />

        <Controller
          control={control}
          name="brandId"
          render={({ field, fieldState }) => (
            <EntityPicker
              kind="brand"
              label="Brand"
              required
              value={field.value === '' ? null : field.value}
              valueName={brandName}
              onChange={(id, name) => {
                field.onChange(id);
                setBrandName(name);
              }}
              {...(fieldState.error?.message === undefined
                ? {}
                : { error: fieldState.error.message })}
            />
          )}
        />

        <Controller
          control={control}
          name="unit"
          render={({ field }) => <UnitPicker value={field.value} onChange={field.onChange} />}
        />
      </Section>

      <Section title="Pricing">
        <View className="flex-row gap-3">
          <View className="flex-1">
            <FormField
              control={control}
              name="purchasePrice"
              label="Purchase"
              required
              placeholder="0.00"
              keyboardType="decimal-pad"
              returnKeyType="next"
            />
          </View>
          <View className="flex-1">
            <FormField
              control={control}
              name="sellingPrice"
              label="Selling"
              required
              placeholder="0.00"
              keyboardType="decimal-pad"
              returnKeyType="done"
            />
          </View>
        </View>
        <Text variant="caption" tone="subtle">
          In rupees. Variants can override either price.
        </Text>
      </Section>

      {isEditing ? (
        <Section title="Variants">
          <Text variant="bodySm" tone="muted">
            Variants are managed on the product page, one at a time — that keeps the identifiers
            future stock records point at intact.
          </Text>
        </Section>
      ) : (
        <Section title="Variants">
          {pendingVariants.length === 0 ? (
            <Text variant="bodySm" tone="muted">
              Optional. Add one for each size or colour you stock — you can also add them later.
            </Text>
          ) : (
            <Card variant="outlined" padding="none" className="overflow-hidden">
              {pendingVariants.map((variant, index) => {
                const attributes = formatVariantLabel(variant);

                return (
                  <View
                    key={variant.key}
                    className={cn(
                      'min-h-touch-min flex-row items-center gap-2 px-4 py-3',
                      index > 0 && 'border-t border-border',
                    )}
                  >
                    <Pressable
                      onPress={() => {
                        setEditingKey(variant.key);
                        setEditorOpen(true);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={attributes === '' ? 'Variant' : attributes}
                      accessibilityHint="Edits this variant"
                      className="flex-1 active:opacity-60"
                    >
                      <Text variant="body" weight="medium" numberOfLines={1}>
                        {attributes === '' ? 'Variant' : attributes}
                      </Text>
                      {variant.sku === undefined ? null : (
                        <Text variant="caption" tone="subtle" numberOfLines={1}>
                          {variant.sku}
                        </Text>
                      )}
                    </Pressable>

                    <Pressable
                      onPress={() => removeVariant(variant.key)}
                      accessibilityRole="button"
                      accessibilityLabel={`Remove ${attributes === '' ? 'variant' : attributes}`}
                      hitSlop={12}
                      className="active:opacity-60"
                    >
                      {/* Palette, not a literal: a fixed grey is a light-mode
                          decision that dark mode never gets told about. */}
                      <Ionicons name="close-circle-outline" size={22} color={colors.subtle} />
                    </Pressable>
                  </View>
                );
              })}
            </Card>
          )}

          <Button
            label="Add variant"
            variant="outline"
            fullWidth
            leftIcon="add"
            onPress={() => {
              setEditingKey(null);
              setEditorOpen(true);
            }}
          />
        </Section>
      )}

      <Button
        label={isEditing ? 'Save changes' : 'Create product'}
        size="lg"
        fullWidth
        loading={submitting}
        // Held while a photo uploads, or the save would leave it behind.
        disabled={photosBusy || (isEditing && !formState.isDirty)}
        onPress={() => {
          void submit();
        }}
        accessibilityHint={
          isEditing ? 'Saves the changes to this product' : 'Creates the product'
        }
      />

      <VariantEditor
        visible={editorOpen}
        variant={editingVariant}
        onClose={() => setEditorOpen(false)}
        onSave={saveVariant}
      />
    </View>
  );
}
