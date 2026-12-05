import { useEffect, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { View } from 'react-native';

import { Field, FormField } from '@/components/form';
import { BottomSheet } from '@/components/overlay';
import { Button, Chip, Text } from '@/components/ui';
import { zodResolver } from '@/lib/validation';

import { inputToPaise, paiseToInput } from '@/lib/format';
import { EMPTY_VARIANT_FORM, variantFormSchema, type VariantFormValues } from './schemas';
import type { ProductVariant } from './types';
import { SizeTypeChips } from './size-type-chips';
import {
  DEFAULT_SIZE_TYPE,
  normalizeVariantColor,
  normalizeVariantSize,
  type SizeType,
} from './variant-label';

/** What a saved variant looks like once prices are back in paise. */
export interface VariantDraft {
  /** Absent for a variant that has not been saved yet. */
  id?: string;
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
  /**
   * The product's variants, oldest first (the order the server lists them in).
   * Their colours are the colour chips, and a new variant starts with the
   * newest one's colour.
   */
  productVariants?: readonly { color?: string | undefined }[];
}

/**
 * The sizes offered as chips, in the order the shop counts them: children's
 * 9 to 13, then 1 upwards. The server takes any size, so a variant saved with
 * one that is not here keeps it, as an extra chip while it is edited.
 */
export const SIZE_CHOICES: readonly string[] = '9 10 11 12 13 1 2 3 4 5 6 7 8'.split(' ');

export interface ProductColors {
  /** Each colour once, in the order the product first used it. */
  options: string[];
  /** The newest variant's colour, which a new variant starts with; `''` if none. */
  latest: string;
}

/**
 * A product's colours, from its variants (oldest first).
 *
 * The sizes of one article are usually all one colour, so the editor offers
 * these as chips and starts a new variant with the latest rather than asking
 * for the same colour on every size. First-use order keeps each chip where it
 * was, so a colour added later lands at the end, next to New.
 */
export function productColors(
  variants: readonly { color?: string | undefined }[],
): ProductColors {
  const options: string[] = [];
  let latest = '';
  for (const variant of variants) {
    const color = normalizeVariantColor(variant.color ?? '');
    if (color === '') continue;
    latest = color;
    if (!options.includes(color)) options.push(color);
  }
  return { options, latest };
}

function toFormValues(
  variant: ProductVariant | VariantDraft | null,
  defaultColor: string,
): VariantFormValues {
  if (variant === null) {
    return { ...EMPTY_VARIANT_FORM, color: defaultColor };
  }

  return {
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
 * person actually does. What makes it quick is that size and colour are taps,
 * not typing: the shop's sizes, and the colours the product already has, with
 * New for another.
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
  productVariants = [],
}: VariantEditorProps) {
  const {
    control,
    handleSubmit,
    reset,
    setValue,
    getValues,
    trigger,
    clearErrors,
    formState: { errors },
  } = useForm<VariantFormValues>({
    resolver: zodResolver(variantFormSchema),
    mode: 'onTouched',
    defaultValues: EMPTY_VARIANT_FORM,
  });
  const color = useWatch({ control, name: 'color' });

  const { options: colorOptions, latest: latestColor } = productColors(productVariants);

  // Per opening of the sheet, so reset as it opens: during render rather than
  // in an effect, which would first paint the last opening's state.
  const [wasVisible, setWasVisible] = useState(visible);
  // The colour a new variant starts with, fixed when the sheet opens: saving
  // a variant updates `productVariants` while the sheet is still closing, and
  // that must not re-seed the form under the user.
  const [startColor, setStartColor] = useState(latestColor);
  // Set while a new colour is being typed: the colour to go back to if it is
  // abandoned (New tapped again).
  const [colorBeforeNew, setColorBeforeNew] = useState<string | null>(null);
  // Colours typed in this opening. They stay chips after another is picked, so
  // changing your mind does not mean typing one again.
  const [typedColors, setTypedColors] = useState<string[]>([]);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setStartColor(latestColor);
      setColorBeforeNew(null);
      setTypedColors([]);
    }
  }

  // Re-seeded on open so editing a second variant does not show the first one's
  // values, and cancelling discards the edit.
  useEffect(() => {
    if (!visible) return;
    reset(toFormValues(variant, startColor));
  }, [visible, variant, startColor, reset]);

  // A variant saved before the chips, with a size or colour they do not offer,
  // keeps it as one more chip, so editing it does not change it.
  const ownSize = normalizeVariantSize(variant?.size ?? '');
  const sizeChoices =
    ownSize === '' || SIZE_CHOICES.includes(ownSize) ? SIZE_CHOICES : [...SIZE_CHOICES, ownSize];
  const colorChoices = [
    ...new Set([...colorOptions, normalizeVariantColor(variant?.color ?? ''), ...typedColors]),
  ].filter((option) => option !== '');

  // With no colours to pick from yet (a product's first variant), the field is
  // simply shown.
  const typingColor = colorBeforeNew !== null || colorChoices.length === 0;

  const pickColor = (option: string): void => {
    setColorBeforeNew(null);
    setValue('color', option, { shouldValidate: true });
  };

  const toggleNewColor = (): void => {
    clearErrors('color');
    if (colorBeforeNew === null) {
      setColorBeforeNew(getValues('color'));
      setValue('color', '');
    } else {
      setValue('color', colorBeforeNew);
      setColorBeforeNew(null);
    }
  };

  // The keyboard's Done: the typed colour becomes a chip, picked. Pressing Add
  // instead needs none of this, since the field already holds the colour.
  const commitNewColor = async (): Promise<void> => {
    if (!(await trigger('color'))) return;
    const typed = normalizeVariantColor(getValues('color'));
    setValue('color', typed);
    setTypedColors((current) => (current.includes(typed) ? current : [...current, typed]));
    setColorBeforeNew(null);
  };

  const submit = handleSubmit((values) => {
    const draft: VariantDraft = {};

    if (variant !== null && 'id' in variant && variant.id !== undefined) {
      draft.id = variant.id;
    }
    // No SKU: the server generates it on create and keeps it on edit.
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
      <View className="gap-4 pb-2">
        {errorMessage === null ? null : (
          <View
            accessible
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            className="rounded-md bg-destructive-subtle px-4 py-3"
          >
            <Text variant="bodySm" tone="destructive">
              {errorMessage}
            </Text>
          </View>
        )}

        {/* Chip rows wrap rather than scroll: the sheet scrolls its own content. */}
        <Controller
          control={control}
          name="size"
          render={({ field, fieldState }) => (
            <Field label="Size" required error={fieldState.error?.message}>
              <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup">
                {sizeChoices.map((option) => (
                  <Chip
                    key={option}
                    label={option}
                    role="radio"
                    selected={normalizeVariantSize(field.value) === option}
                    accessibilityLabel={`Size ${option}`}
                    onPress={() => {
                      field.onChange(option);
                    }}
                  />
                ))}
              </View>
            </Field>
          )}
        />

        {colorChoices.length === 0 ? (
          <FormField
            control={control}
            name="color"
            label="Colour"
            required
            placeholder="Black"
            autoCapitalize="words"
            autoCorrect={false}
            returnKeyType="done"
            onSubmitEditing={() => {
              void commitNewColor();
            }}
          />
        ) : (
          // While a new colour is typed, its error shows under the field.
          <Field label="Colour" required error={typingColor ? undefined : errors.color?.message}>
            <View className="gap-3">
              <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup">
                {colorChoices.map((option) => (
                  <Chip
                    key={option}
                    label={option}
                    role="radio"
                    selected={!typingColor && normalizeVariantColor(color) === option}
                    accessibilityLabel={`Colour ${option}`}
                    onPress={() => {
                      pickColor(option);
                    }}
                  />
                ))}
                <Chip
                  label="New"
                  icon="add"
                  selected={typingColor}
                  accessibilityLabel="Add a colour"
                  onPress={toggleNewColor}
                />
              </View>
              {typingColor ? (
                <FormField
                  control={control}
                  name="color"
                  label="New colour"
                  placeholder="Brown"
                  autoFocus
                  autoCapitalize="words"
                  autoCorrect={false}
                  returnKeyType="done"
                  onSubmitEditing={() => {
                    void commitNewColor();
                  }}
                />
              ) : null}
            </View>
          </Field>
        )}

        <Controller
          control={control}
          name="sizeType"
          render={({ field }) => (
            <Field label="Size type">
              <SizeTypeChips
                value={field.value}
                onChange={(next) => {
                  if (next !== null) field.onChange(next);
                }}
              />
            </Field>
          )}
        />

        <FormField
          control={control}
          name="barcode"
          label="Barcode"
          placeholder="8901234567890"
          keyboardType="number-pad"
          autoCorrect={false}
          returnKeyType="next"
        />

        <Text variant="label" tone="muted" weight="semibold" className="uppercase">
          Price overrides
        </Text>
        <Text variant="caption" tone="subtle" className="-mt-2">
          Blank uses the product&apos;s price.
        </Text>

        <View className="flex-row gap-3">
          <View className="flex-1">
            <FormField
              control={control}
              name="purchasePrice"
              label="Purchase"
              prefix="₹"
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
              prefix="₹"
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
    </BottomSheet>
  );
}
