import { useState } from 'react';
import { View } from 'react-native';

import { TextInput } from '@/components/form';
import { BottomSheet } from '@/components/overlay';
import { Button, Text, ToggleRow } from '@/components/ui';
import type { OrderLine } from '@/features/purchasing/order-lines-table';
import { formatCount, inputToPaise, paiseToInput } from '@/lib/format';

/** Which lines a new rate is for: the one tapped, or every line of its article. */
export type RateScope = 'line' | 'article';

export interface SaleRateSheetProps {
  visible: boolean;
  /** The line whose rate was tapped. The caller keeps it while the sheet closes. */
  line: OrderLine | undefined;
  /** Lines of the same article on the sale, this one included. */
  articleLineCount: number;
  /** The new rate in rupees, normalised ("4500", "4499.50"). */
  onApply: (unitPrice: string, scope: RateScope) => void;
  onClose: () => void;
}

/**
 * Changing a rate on a sale: the discount given at the counter.
 *
 * A line starts at the catalog's selling price, which the table shows rather
 * than offering a field for on every row. When a customer is given a better
 * price, it is changed here. A price agreed for an article usually holds for
 * every size of it, so it can be applied to all of them at once.
 */
export function SaleRateSheet({
  visible,
  line,
  articleLineCount,
  onApply,
  onClose,
}: SaleRateSheetProps) {
  const [wasVisible, setWasVisible] = useState(visible);
  const [draft, setDraft] = useState(line?.unitPrice ?? '');
  const [allSizes, setAllSizes] = useState(false);
  const [touched, setTouched] = useState(false);
  // Per opening, so reset as it opens: during render rather than in an effect,
  // which would first paint the last opening's value.
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setDraft(line?.unitPrice ?? '');
      setAllSizes(false);
      setTouched(false);
    }
  }

  const paise = inputToPaise(draft);
  const error = !touched
    ? undefined
    : draft.trim() === ''
      ? 'Rate is required.'
      : paise === null
        ? 'Enter the rate as a number, up to two decimal places.'
        : undefined;

  const apply = (): void => {
    setTouched(true);
    if (paise === null) return;
    onApply(paiseToInput(paise), allSizes && articleLineCount > 1 ? 'article' : 'line');
  };

  return (
    <BottomSheet visible={visible} onClose={onClose} title="Rate">
      <View className="gap-4 pb-2">
        <Text variant="bodySm" tone="muted">
          {line?.label ?? ''}
        </Text>

        <TextInput
          label="Rate"
          prefix="₹"
          value={draft}
          onChangeText={setDraft}
          keyboardType="decimal-pad"
          inputMode="decimal"
          autoFocus
          selectTextOnFocus
          returnKeyType="done"
          onSubmitEditing={apply}
          error={error}
        />

        {articleLineCount > 1 ? (
          <ToggleRow
            label={`Same rate for all ${formatCount(articleLineCount)} sizes`}
            value={allSizes}
            onValueChange={setAllSizes}
          />
        ) : null}

        <View className="flex-row gap-3 pt-1">
          <View className="flex-1">
            <Button label="Cancel" variant="ghost" fullWidth onPress={onClose} />
          </View>
          <View className="flex-1">
            <Button label="Apply" fullWidth onPress={apply} />
          </View>
        </View>
      </View>
    </BottomSheet>
  );
}
