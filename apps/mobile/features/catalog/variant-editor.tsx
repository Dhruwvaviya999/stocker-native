import { useEffect } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { ScrollView, View } from 'react-native';

import { FormField } from '@/components/form';
import { BottomSheet } from '@/components/overlay';
import { Button, Text } from '@/components/ui';
import { zodResolver } from '@/lib/validation';

import { inputToPaise, paiseToInput } from '@/lib/format';
import { EMPTY_VARIANT_FORM, variantFormSchema, type VariantFormValues } from './schemas';
import type { ProductVariant } from './types';
import { SizeTypeChips } from './size-type-chips';
import { DEFAULT_SIZE_TYPE, type SizeType } from './variant-label';

const SHEET_MAX_HEIGHT = 460;

/** What a saved variant looks like once prices are back in paise. */
export interface VariantDraft {
  /** Absent for a variant that has not been saved yet. */
  id?: string;
  sku?: string;
  barcode?: string;
  size?: string;
  color?: string;
  sizeType?: SizeType;
  sellingPriceOverridePaise?: number;
  purchasePriceOverridePaise?: number;
}

export interface VariantEditorProps {
  visible: boolean;
  /** The variant being edited, or `null` when adding a new one. */
  variant: ProductVariant | VariantDraft | null;
  onClose: () => void;
  onSave: (draft: VariantDraft) => void;
  /**
   * Offered only when editing a saved, active variant. Deactivates rather than
   * deletes — the variant's id is what stock records point at.
   */
  onDeactivate?: () => void;
  saving?: boolean;
  deactivating?: boolean;
  errorMessage?: string | null;
}

function toFormValues(variant: ProductVariant | VariantDraft | null): VariantFormValues {
  if (variant === null) {
    return EMPTY_VARIANT_FORM;
  }

  return {
    sku: variant.sku ?? '',
    barcode: variant.barcode ?? '',
    size: variant.size ?? '',
    color: variant.color ?? '',
    sizeType: variant.sizeType ?? DEFAULT_SIZE_TYPE,
    sellingPrice:
      variant.sellingPriceOverridePaise === undefined
        ? ''
        : paiseToInput(variant.sellingPriceOverridePaise),
    purchasePrice:
      variant.purchasePriceOverridePaise === undefined
        ? ''
        : paiseToInput(variant.purchasePriceOverridePaise),
  };
}

/**
 * Adds or edits one variant, in a bottom sheet.
 *
 * Deliberately NOT a matrix builder that generates every size × colour
 * combination. That sounds efficient and is miserable on a phone: it produces
 * dozens of rows nobody asked for, each needing its own barcode, and no way to
 * say "this one size is out of production". One variant at a time is what a
 * person actually does.
 *
 * Blank price fields mean "inherit the product's price", which is why they are
 * optional and why an empty string is not zero.
 */
export function VariantEditor({
  visible,
  variant,
  onClose,
  onSave,
  onDeactivate,
  saving = false,
  deactivating = false,
  errorMessage = null,
}: VariantEditorProps) {
  const { control, handleSubmit, reset } = useForm<VariantFormValues>({
    resolver: zodResolver(variantFormSchema),
    mode: 'onTouched',
    defaultValues: EMPTY_VARIANT_FORM,
  });

  // Re-seeded on open so editing a second variant does not show the first one's
  // values, and cancelling discards the edit.
  useEffect(() => {
    if (!visible) return;
    reset(toFormValues(variant));
  }, [visible, variant, reset]);

  const submit = handleSubmit((values) => {
    const draft: VariantDraft = {};

    if (variant !== null && 'id' in variant && variant.id !== undefined) {
      draft.id = variant.id;
    }
    if (values.sku !== '') draft.sku = values.sku;
    if (values.barcode !== '') draft.barcode = values.barcode;
    // Required by the schema, so always present — and always sent, which is what
    // completes a legacy variant that was saved without them.
    draft.size = values.size;
    draft.color = values.color;
    draft.sizeType = values.sizeType;

    // `?? undefined` so a blank field stays absent rather than becoming 0 —
    // absent means "inherit", zero would mean "free".
    const selling = inputToPaise(values.sellingPrice);
    if (selling !== null) draft.sellingPriceOverridePaise = selling;
    const purchase = inputToPaise(values.purchasePrice);
    if (purchase !== null) draft.purchasePriceOverridePaise = purchase;

    onSave(draft);
  });

  const isEditing = variant !== null && 'id' in variant && variant.id !== undefined;

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title={isEditing ? 'Edit variant' : 'Add variant'}
    >
      <ScrollView style={{ maxHeight: SHEET_MAX_HEIGHT }} keyboardShouldPersistTaps="handled">
        <View className="gap-4 pb-2">
          {errorMessage === null ? null : (
            <View
              accessible
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              className="rounded-lg bg-destructive-subtle px-4 py-3"
            >
              <Text variant="bodySm" tone="destructive">
                {errorMessage}
              </Text>
            </View>
          )}

          <View className="flex-row gap-3">
            <View className="flex-1">
              <FormField
                control={control}
                name="size"
                label="Size"
                required
                placeholder="9"
                autoCapitalize="characters"
                autoCorrect={false}
                returnKeyType="next"
              />
            </View>
            <View className="flex-1">
              <FormField
                control={control}
                name="color"
                label="Colour"
                required
                placeholder="Black"
                autoCapitalize="words"
                autoCorrect={false}
                returnKeyType="next"
              />
            </View>
          </View>

          <Controller
            control={control}
            name="sizeType"
            render={({ field }) => (
              <View className="gap-2">
                <Text variant="label" weight="medium">
                  Size type
                </Text>
                <SizeTypeChips
                  value={field.value}
                  onChange={(next) => {
                    if (next !== null) field.onChange(next);
                  }}
                />
              </View>
            )}
          />

          <FormField
            control={control}
            name="sku"
            label="SKU"
            hint="Left blank, one is generated from the article number."
            placeholder="AIR-1024-9-BLACK"
            autoCapitalize="characters"
            autoCorrect={false}
            returnKeyType="next"
          />

          <FormField
            control={control}
            name="barcode"
            label="Barcode"
            hint="Optional. 6 to 64 digits."
            placeholder="8901234567890"
            keyboardType="number-pad"
            autoCorrect={false}
            returnKeyType="next"
          />

          <Text variant="label" tone="muted" weight="semibold" className="uppercase">
            Price overrides
          </Text>
          <Text variant="caption" tone="subtle" className="-mt-2">
            Leave blank to use the product&apos;s prices.
          </Text>

          <View className="flex-row gap-3">
            <View className="flex-1">
              <FormField
                control={control}
                name="purchasePrice"
                label="Purchase"
                placeholder="—"
                keyboardType="decimal-pad"
                returnKeyType="next"
              />
            </View>
            <View className="flex-1">
              <FormField
                control={control}
                name="sellingPrice"
                label="Selling"
                placeholder="—"
                keyboardType="decimal-pad"
                returnKeyType="done"
              />
            </View>
          </View>

          <View className="flex-row gap-3 pt-1">
            <View className="flex-1">
              <Button label="Cancel" variant="ghost" fullWidth onPress={onClose} />
            </View>
            <View className="flex-1">
              <Button
                label={isEditing ? 'Save' : 'Add'}
                fullWidth
                loading={saving}
                onPress={() => {
                  void submit();
                }}
              />
            </View>
          </View>

          {onDeactivate === undefined ? null : (
            <Button
              label="Deactivate variant"
              variant="destructive"
              fullWidth
              leftIcon="archive-outline"
              loading={deactivating}
              onPress={onDeactivate}
              accessibilityHint="Retires this variation. It stays on record and can be restored."
            />
          )}
        </View>
      </ScrollView>
    </BottomSheet>
  );
}
