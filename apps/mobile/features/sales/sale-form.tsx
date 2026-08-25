import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { TextInput } from '@/components/form';
import { Button, Card, Divider, Text } from '@/components/ui';
import { formatPaise, inputToPaise, paiseToInput } from '@/features/catalog/money';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import type { SaleItemInput } from './api';
import { CustomerPicker } from './customer-picker';
import { SaleVariantPicker, type PickedSaleVariant } from './sale-variant-picker';
import type { SaleDetail } from './types';

const ICON_SIZE = 18;

/** One line as it is being edited. Strings, so a half-typed value is valid. */
interface DraftLine {
  variantId: string;
  label: string;
  subLabel: string;
  quantity: string;
  unitPrice: string;
}

/**
 * What the form produces.
 *
 * `customer` is ALWAYS present and explicit, with `null` meaning walk-in. The
 * two callers need different things from that and the form must not guess: the
 * CREATE screen drops a null, because an absent customer is already a walk-in
 * there, while the EDIT screen sends it, because `null` is the only way to
 * clear a customer already on the sale. Collapsing the two into an optional
 * field would make "leave alone" and "remove" indistinguishable.
 */
export interface SaleFormOutput {
  customer: string | null;
  items: SaleItemInput[];
  notes?: string;
}

export interface SaleFormProps {
  /** Absent when creating. */
  sale?: SaleDetail;
  submitLabel: string;
  submitting: boolean;
  errorMessage: string | null;
  onSubmit: (output: SaleFormOutput) => void;
  onCancel: () => void;
}

function initialLines(sale: SaleDetail | undefined): DraftLine[] {
  if (sale === undefined) return [];

  return sale.items.map((item) => {
    const attributes = [item.variant?.size, item.variant?.color].filter(
      (part): part is string => part !== undefined && part !== '',
    );

    return {
      variantId: item.variant?.variantId ?? '',
      label:
        item.variant === null
          ? 'Unknown item'
          : `${item.variant.articleName}${attributes.length === 0 ? '' : ` · ${attributes.join(' / ')}`}`,
      subLabel: item.variant?.sku ?? '',
      quantity: String(item.quantity),
      unitPrice: paiseToInput(item.unitSellingPricePaise),
    };
  });
}

/**
 * Drafting a sale.
 *
 * SECTIONED rather than one long scroll — customer, then items, then notes. The
 * sections match the order somebody at a counter actually thinks in: who is this
 * for, what are they buying, and is there anything to note.
 *
 * PRICES ARE TYPED IN RUPEES and converted to paise on submit. `inputToPaise` is
 * the single conversion point; nothing here multiplies by 100.
 *
 * THE PRICE IS EDITABLE, and prefilled from the catalog. A shop gives discounts,
 * and a form that refused to record one would be a form people worked around by
 * recording the wrong sale.
 *
 * The running total is computed from the typed values so it moves as they do —
 * but the SERVER recomputes the subtotal it stores, and that is the one that
 * counts.
 *
 * NOTHING HERE MOVES STOCK. Saving produces a DRAFT; the goods leave at
 * fulfilment, two deliberate steps later.
 */
export function SaleForm({
  sale,
  submitLabel,
  submitting,
  errorMessage,
  onSubmit,
  onCancel,
}: SaleFormProps) {
  const colors = useThemeColors();

  const [customerId, setCustomerId] = useState<string | null>(sale?.customer?.id ?? null);
  const [customerName, setCustomerName] = useState<string | null>(sale?.customer?.name ?? null);
  const [lines, setLines] = useState<DraftLine[]>(() => initialLines(sale));
  const [notes, setNotes] = useState(sale?.notes ?? '');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [touched, setTouched] = useState(false);

  function addLine(picked: PickedSaleVariant): void {
    const attributes = [picked.size, picked.color].filter(
      (part): part is string => part !== undefined && part !== '',
    );

    setLines((current) => [
      ...current,
      {
        variantId: picked.variantId,
        label:
          attributes.length === 0
            ? picked.articleName
            : `${picked.articleName} · ${attributes.join(' / ')}`,
        subLabel: `${picked.articleNo} · ${picked.sku}`,
        quantity: '1',
        // Prefilled from the catalog, and freely editable — the catalog price is
        // a starting point, not the price this customer was given.
        unitPrice: paiseToInput(picked.sellingPricePaise),
      },
    ]);
  }

  function updateLine(variantId: string, patch: Partial<DraftLine>): void {
    setLines((current) =>
      current.map((line) => (line.variantId === variantId ? { ...line, ...patch } : line)),
    );
  }

  function removeLine(variantId: string): void {
    setLines((current) => current.filter((line) => line.variantId !== variantId));
  }

  const parsedLines = lines.map((line) => {
    const quantity = /^\d+$/.test(line.quantity.trim())
      ? Number.parseInt(line.quantity.trim(), 10)
      : null;
    const pricePaise = inputToPaise(line.unitPrice);
    return { line, quantity, pricePaise };
  });

  const invalidLine = parsedLines.find(
    ({ quantity, pricePaise }) => quantity === null || quantity < 1 || pricePaise === null,
  );

  const subtotalPaise = parsedLines.reduce(
    (sum, { quantity, pricePaise }) => sum + (quantity ?? 0) * (pricePaise ?? 0),
    0,
  );

  const totalQuantity = parsedLines.reduce((sum, { quantity }) => sum + (quantity ?? 0), 0);

  const validationError =
    lines.length === 0
      ? 'Add at least one item.'
      : invalidLine !== undefined
        ? 'Every line needs a whole quantity of at least 1 and a valid price.'
        : null;

  const canSubmit = validationError === null && !submitting;

  function submit(): void {
    setTouched(true);
    if (!canSubmit) return;

    const output: SaleFormOutput = {
      customer: customerId,
      items: parsedLines.map(({ line, quantity, pricePaise }) => ({
        variant: line.variantId,
        quantity: quantity!,
        unitSellingPricePaise: pricePaise!,
      })),
    };
    if (notes.trim() !== '') output.notes = notes.trim();

    onSubmit(output);
  }

  return (
    <View className="gap-6 px-gutter py-4">
      {/* ----------------------------------------------------------------- */}
      {/* 1. Customer                                                        */}
      {/* ----------------------------------------------------------------- */}

      <View className="gap-2">
        <Text variant="label" weight="semibold" tone="muted">
          1 · CUSTOMER
        </Text>
        <CustomerPicker
          value={customerId}
          valueName={customerName}
          onChange={(id, name) => {
            setCustomerId(id);
            setCustomerName(name);
          }}
        />
        <Text variant="caption" tone="subtle">
          A walk-in sale is complete without a name. Add one only if it is worth keeping.
        </Text>
      </View>

      {/* ----------------------------------------------------------------- */}
      {/* 2. Items                                                           */}
      {/* ----------------------------------------------------------------- */}

      <View className="gap-2">
        <View className="flex-row items-center justify-between">
          <Text variant="label" weight="semibold" tone="muted">
            2 · ITEMS ({lines.length})
          </Text>
          <Button label="Add item" size="sm" leftIcon="add" onPress={() => setPickerOpen(true)} />
        </View>

        {lines.length === 0 ? (
          <Card padding="lg" className="items-center gap-1">
            <Ionicons name="cart-outline" size={28} color={colors.subtle} />
            <Text variant="bodySm" tone="muted" className="text-center">
              No items yet. Search the catalog to add what is being sold.
            </Text>
          </Card>
        ) : (
          lines.map(({ variantId, label, subLabel, quantity, unitPrice }) => {
            const parsed = parsedLines.find((entry) => entry.line.variantId === variantId);
            const lineTotal = (parsed?.quantity ?? 0) * (parsed?.pricePaise ?? 0);

            return (
              <Card key={variantId} padding="md" className="gap-3">
                <View className="flex-row items-start gap-2">
                  <View className="flex-1 gap-0.5">
                    <Text variant="bodySm" weight="medium" numberOfLines={2}>
                      {label}
                    </Text>
                    <Text variant="caption" tone="subtle" numberOfLines={1}>
                      {subLabel}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => removeLine(variantId)}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${label}`}
                    className="h-touch-min w-touch-min items-center justify-center rounded-full active:bg-surface-secondary"
                  >
                    <Ionicons name="close" size={ICON_SIZE} color={colors.destructive} />
                  </Pressable>
                </View>

                <View className="flex-row gap-3">
                  <View className="flex-1">
                    <TextInput
                      label="Quantity"
                      value={quantity}
                      onChangeText={(value) => updateLine(variantId, { quantity: value })}
                      keyboardType="number-pad"
                      inputMode="numeric"
                      placeholder="0"
                    />
                  </View>
                  <View className="flex-1">
                    <TextInput
                      label="Unit price (₹)"
                      value={unitPrice}
                      onChangeText={(value) => updateLine(variantId, { unitPrice: value })}
                      keyboardType="decimal-pad"
                      inputMode="decimal"
                      placeholder="0.00"
                    />
                  </View>
                </View>

                <View className="flex-row items-center justify-between">
                  <Text variant="caption" tone="subtle">
                    Line total
                  </Text>
                  <Text variant="bodySm" weight="semibold">
                    {formatPaise(lineTotal)}
                  </Text>
                </View>
              </Card>
            );
          })
        )}

        {lines.length === 0 ? null : (
          <Card padding="md" className="gap-2">
            <View className="flex-row items-center justify-between">
              <Text variant="bodySm" weight="semibold">
                Subtotal
              </Text>
              <Text variant="body" weight="semibold">
                {formatPaise(subtotalPaise)}
              </Text>
            </View>
            <View className="flex-row items-center justify-between">
              <Text variant="caption" tone="subtle">
                Units
              </Text>
              <Text variant="caption" tone="muted">
                {totalQuantity}
              </Text>
            </View>
            {/* Said out loud, because otherwise somebody trusts this over the
                figure the server stores a moment later. */}
            <Text variant="caption" tone="subtle">
              The server recalculates this when the sale is saved.
            </Text>
          </Card>
        )}
      </View>

      {/* ----------------------------------------------------------------- */}
      {/* 3. Notes                                                           */}
      {/* ----------------------------------------------------------------- */}

      <View className="gap-3">
        <Text variant="label" weight="semibold" tone="muted">
          3 · NOTES
        </Text>

        <TextInput
          label="Notes (optional)"
          value={notes}
          onChangeText={setNotes}
          placeholder="Discount agreed, collection time, anything worth keeping"
          multiline
        />
      </View>

      <Divider />

      {/*
        Stated on the drafting screen rather than discovered at fulfilment: a
        draft commits nothing, and somebody who thinks saving has reserved the
        goods will be surprised by the stock refusal later.
      */}
      <Text variant="caption" tone="subtle">
        Saving records the sale only. No stock moves until it is fulfilled.
      </Text>

      {errorMessage === null ? null : (
        <Card padding="md">
          <Text variant="bodySm" tone="destructive">
            {errorMessage}
          </Text>
        </Card>
      )}

      {touched && validationError !== null ? (
        <Text variant="bodySm" tone="destructive">
          {validationError}
        </Text>
      ) : null}

      <View className="gap-2">
        <Button
          label={submitLabel}
          onPress={submit}
          loading={submitting}
          disabled={submitting}
          fullWidth
        />
        <Button label="Cancel" variant="ghost" onPress={onCancel} disabled={submitting} fullWidth />
      </View>

      <SaleVariantPicker
        visible={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onPick={addLine}
        excludeVariantIds={lines.map((line) => line.variantId)}
      />
    </View>
  );
}
