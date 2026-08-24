import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { TextInput } from '@/components/form';
import { Button, Card, Divider, Text } from '@/components/ui';
import { formatPaise, inputToPaise, paiseToInput } from '@/features/catalog/money';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import { SupplierPicker } from './supplier-picker';
import type { PurchaseOrderDetail } from './types';
import type { PurchaseOrderInput } from './api';
import { VariantPicker, type PickedVariant } from './variant-picker';

const ICON_SIZE = 18;

/** One line as it is being edited. Strings, so a half-typed value is valid. */
interface DraftLine {
  variantId: string;
  label: string;
  subLabel: string;
  quantity: string;
  unitPrice: string;
}

export interface PurchaseOrderFormProps {
  /** Absent when creating. */
  order?: PurchaseOrderDetail;
  submitLabel: string;
  submitting: boolean;
  errorMessage: string | null;
  onSubmit: (input: PurchaseOrderInput) => void;
  onCancel: () => void;
}

function initialLines(order: PurchaseOrderDetail | undefined): DraftLine[] {
  if (order === undefined) return [];

  return order.items.map((item) => ({
    variantId: item.variant?.variantId ?? '',
    label:
      item.variant === null
        ? 'Unknown item'
        : `${item.variant.articleName}${
            [item.variant.size, item.variant.color].filter(Boolean).length > 0
              ? ` · ${[item.variant.size, item.variant.color].filter(Boolean).join(' / ')}`
              : ''
          }`,
    subLabel: item.variant?.sku ?? '',
    quantity: String(item.orderedQuantity),
    unitPrice: paiseToInput(item.unitPurchasePricePaise),
  }));
}

/**
 * Drafting a purchase order.
 *
 * SECTIONED rather than one long scroll — supplier, then items, then details.
 * Section 41 rules out cramming it into a single wall of fields, and the
 * sections match the order somebody actually thinks in: who am I buying from,
 * what am I buying, and what should I note about it.
 *
 * PRICES ARE TYPED IN RUPEES and converted to paise on submit. `inputToPaise` is
 * the single conversion point; nothing here multiplies by 100.
 *
 * The running total is computed from the typed values so it moves as they do —
 * but the SERVER recomputes the subtotal it stores, and that is the one that
 * counts.
 */
export function PurchaseOrderForm({
  order,
  submitLabel,
  submitting,
  errorMessage,
  onSubmit,
  onCancel,
}: PurchaseOrderFormProps) {
  const colors = useThemeColors();

  const [supplierId, setSupplierId] = useState<string | null>(order?.supplier?.id ?? null);
  const [supplierName, setSupplierName] = useState<string | null>(order?.supplier?.name ?? null);
  const [lines, setLines] = useState<DraftLine[]>(() => initialLines(order));
  const [reference, setReference] = useState(order?.supplierReference ?? '');
  const [notes, setNotes] = useState(order?.notes ?? '');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [touched, setTouched] = useState(false);

  function addLine(picked: PickedVariant): void {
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
        // Prefilled from the catalog, and freely editable — the catalog default
        // is a starting point, not the agreed price.
        unitPrice: paiseToInput(picked.purchasePricePaise),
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
    (sum, { quantity, pricePaise }) =>
      sum + (quantity ?? 0) * (pricePaise ?? 0),
    0,
  );

  // The supplier case is deliberately absent: the picker renders its own inline
  // error, and repeating the same sentence at the foot of the form says it twice
  // for one problem.
  const validationError =
    lines.length === 0
      ? 'Add at least one item.'
      : invalidLine !== undefined
        ? 'Every line needs a whole quantity of at least 1 and a valid price.'
        : null;

  const canSubmitForm = supplierId !== null && validationError === null;

  const canSubmit = canSubmitForm && !submitting;

  function submit(): void {
    setTouched(true);
    if (!canSubmit || supplierId === null) return;

    const input: PurchaseOrderInput = {
      supplier: supplierId,
      items: parsedLines.map(({ line, quantity, pricePaise }) => ({
        variant: line.variantId,
        orderedQuantity: quantity!,
        unitPurchasePricePaise: pricePaise!,
      })),
    };
    if (reference.trim() !== '') input.supplierReference = reference.trim();
    if (notes.trim() !== '') input.notes = notes.trim();

    onSubmit(input);
  }

  return (
    <View className="gap-6 px-gutter py-4">
      {/* ----------------------------------------------------------------- */}
      {/* 1. Supplier                                                        */}
      {/* ----------------------------------------------------------------- */}

      <View className="gap-2">
        <Text variant="label" weight="semibold" tone="muted">
          1 · SUPPLIER
        </Text>
        <SupplierPicker
          value={supplierId}
          valueName={supplierName}
          onChange={(id, name) => {
            setSupplierId(id);
            setSupplierName(name);
          }}
          {...(touched && supplierId === null ? { error: 'Choose a supplier.' } : {})}
        />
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
            <Ionicons name="cube-outline" size={28} color={colors.subtle} />
            <Text variant="bodySm" tone="muted" className="text-center">
              No items yet. Search the catalog to add what you are ordering.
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
            {/* Said out loud, because otherwise somebody trusts this over the
                figure the server stores a moment later. */}
            <Text variant="caption" tone="subtle">
              The server recalculates this when the order is saved.
            </Text>
          </Card>
        )}
      </View>

      {/* ----------------------------------------------------------------- */}
      {/* 3. Details                                                         */}
      {/* ----------------------------------------------------------------- */}

      <View className="gap-3">
        <Text variant="label" weight="semibold" tone="muted">
          3 · DETAILS
        </Text>

        <TextInput
          label="Supplier reference (optional)"
          value={reference}
          onChangeText={setReference}
          placeholder="Their order number"
        />

        <TextInput
          label="Notes (optional)"
          value={notes}
          onChangeText={setNotes}
          placeholder="Delivery instructions, agreed terms"
          multiline
        />
      </View>

      <Divider />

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

      <VariantPicker
        visible={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onPick={addLine}
        excludeVariantIds={lines.map((line) => line.variantId)}
      />
    </View>
  );
}
