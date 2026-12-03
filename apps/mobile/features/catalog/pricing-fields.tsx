import { useState } from 'react';
import {
  Controller,
  type Control,
  type UseFormGetValues,
  type UseFormSetValue,
} from 'react-hook-form';
import { View } from 'react-native';

import { TextInput } from '@/components/form';
import { Chip } from '@/components/ui';
import { inputToPaise, paiseToInput } from '@/lib/format';

import {
  formatMargin,
  marginFromPrices,
  MARGIN_PRESETS_BPS,
  parseMargin,
  purchaseFromMargin,
} from './margin';
import type { ProductFormValues } from './schemas';

export interface PricingFieldsProps {
  control: Control<ProductFormValues>;
  getValues: UseFormGetValues<ProductFormValues>;
  setValue: UseFormSetValue<ProductFormValues>;
}

/** The margin two typed prices imply, as the field shows it; blank if either is missing. */
function impliedMargin(sellingText: string, purchaseText: string): string {
  const selling = inputToPaise(sellingText);
  const purchase = inputToPaise(purchaseText);
  const bps = selling === null || purchase === null ? null : marginFromPrices(selling, purchase);
  return bps === null ? '' : formatMargin(bps);
}

/**
 * Selling price, margin and purchase price, kept in step.
 *
 * Footwear is bought at a margin on the selling price (the MRP), so the margin
 * is the input people think in and the purchase price follows from it. The
 * purchase price stays typeable for the article bought at an odd figure; typing
 * it makes the margin follow instead.
 *
 * Which of the two leads is remembered: after a margin is typed (or picked), a
 * change of selling price moves the purchase price and the margin holds. After
 * a purchase price is typed, a change of selling price moves the margin. The
 * margin itself is never saved; it is always worked out from the two prices.
 */
export function PricingFields({ control, getValues, setValue }: PricingFieldsProps) {
  const [margin, setMargin] = useState(() =>
    impliedMargin(getValues('sellingPrice'), getValues('purchasePrice')),
  );
  const [marginLeads, setMarginLeads] = useState(false);

  const fillPurchase = (sellingText: string, bps: number): void => {
    const selling = inputToPaise(sellingText);
    if (selling === null) return;
    setValue('purchasePrice', paiseToInput(purchaseFromMargin(selling, bps)), {
      shouldDirty: true,
      shouldValidate: true,
    });
  };

  const changeMargin = (text: string): void => {
    setMargin(text);
    setMarginLeads(true);
    const bps = parseMargin(text);
    if (bps !== null) fillPurchase(getValues('sellingPrice'), bps);
  };

  const marginBps = parseMargin(margin);
  const marginError =
    marginLeads && margin.trim() !== '' && marginBps === null
      ? 'Enter a margin below 100%.'
      : undefined;

  return (
    <View className="gap-3">
      <Controller
        control={control}
        name="sellingPrice"
        render={({ field, fieldState }) => (
          <TextInput
            label="Selling"
            required
            prefix="₹"
            placeholder="0.00"
            keyboardType="decimal-pad"
            returnKeyType="next"
            value={field.value}
            onBlur={field.onBlur}
            error={fieldState.error?.message}
            onChangeText={(text) => {
              field.onChange(text);
              if (marginLeads && marginBps !== null) {
                fillPurchase(text, marginBps);
              } else {
                setMargin(impliedMargin(text, getValues('purchasePrice')));
              }
            }}
          />
        )}
      />

      <View className="flex-row gap-3">
        <View className="flex-1">
          <TextInput
            label="Margin"
            suffix="%"
            placeholder="0"
            hint="On selling price"
            keyboardType="decimal-pad"
            returnKeyType="next"
            value={margin}
            onChangeText={changeMargin}
            error={marginError}
          />
        </View>
        <View className="flex-1">
          <Controller
            control={control}
            name="purchasePrice"
            render={({ field, fieldState }) => (
              <TextInput
                label="Purchase"
                required
                prefix="₹"
                placeholder="0.00"
                keyboardType="decimal-pad"
                returnKeyType="done"
                value={field.value}
                onBlur={field.onBlur}
                error={fieldState.error?.message}
                onChangeText={(text) => {
                  field.onChange(text);
                  setMarginLeads(false);
                  setMargin(impliedMargin(getValues('sellingPrice'), text));
                }}
              />
            )}
          />
        </View>
      </View>

      <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup">
        {MARGIN_PRESETS_BPS.map((bps) => (
          <Chip
            key={bps}
            role="radio"
            label={`${formatMargin(bps)}%`}
            accessibilityLabel={`Margin ${formatMargin(bps)}%`}
            selected={marginBps === bps}
            onPress={() => changeMargin(formatMargin(bps))}
          />
        ))}
      </View>
    </View>
  );
}
