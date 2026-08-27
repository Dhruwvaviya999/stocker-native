import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { TextInput } from '@/components/form';
import { Button, Card, Divider, Text } from '@/components/ui';
import { formatPaise, inputToPaise, paiseToInput } from '@/features/catalog/money';
import {
  describeScan,
  isOperable,
  ScanButton,
  ScannerSheet,
  type BarcodeLookup,
} from '@/features/scanner';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import { SupplierPicker } from './supplier-picker';
import type { PurchaseOrderDetail } from './types';
import type { PurchaseOrderInput } from './api';
import { VariantPicker, type PickedVariant } from './variant-picker';

const ICON_SIZE = 18;

/**
 * The most lines either document may carry.
 *
 * MIRRORS THE SERVER, which caps the items array at 200
 * (`@ArrayMaxSize` on the create and update DTOs). Without a matching ceiling
 * here a scanned basket sails past it and fails wholesale at submit, after
 * everything has been scanned — the one moment where an unactionable rejection
 * costs the most work. Enforced where the line is added, so the refusal lands
 * on the scan that would have broken it.
 */
const MAX_LINES = 200;

/** One line as it is being edited. Strings, so a half-typed value is valid. */
interface DraftLine {
  variantId: string;
  label: string;
  subLabel: string;
  quantity: string;
  unitPrice: string;
}

/**
 * One line to seed a NEW order with.
 *
 * ============ WHERE THIS COMES FROM, AND WHAT IT IS NOT ============
 * The low-stock screens hand this over so somebody who has just seen "4 left,
 * reorder at 20" does not have to search the catalog for the thing they are
 * looking at. It is a starting point, nothing more:
 *
 *   - the order is still a DRAFT and still has to be submitted deliberately
 *   - NO supplier is chosen; there is no authoritative preferred supplier in
 *     the model, and guessing one would put a name on a commitment nobody made
 *   - the quantity is the Phase 12 suggestion, and is editable like any other
 *
 * Ignored entirely when editing an existing order — an order already has its
 * lines, and seeding one over them would be destroying somebody's work.
 * ==================================================================
 */
export interface PurchaseOrderSeedLine {
  variantId: string;
  label: string;
  subLabel: string;
  /** Empty string when nothing sensible can be suggested. */
  quantity: string;
}

export interface PurchaseOrderFormProps {
  /** Absent when creating. */
  order?: PurchaseOrderDetail;
  /** Prefills the first line on a NEW order. See `PurchaseOrderSeedLine`. */
  seedLine?: PurchaseOrderSeedLine;
  submitLabel: string;
  submitting: boolean;
  errorMessage: string | null;
  onSubmit: (input: PurchaseOrderInput) => void;
  onCancel: () => void;
}

function initialLines(
  order: PurchaseOrderDetail | undefined,
  seed: PurchaseOrderSeedLine | undefined,
): DraftLine[] {
  if (order === undefined) {
    // The seed only ever applies to a new order, and only when it names a
    // variant — a line with no variant could not be submitted anyway.
    return seed === undefined || seed.variantId === ''
      ? []
      : [{ ...seed, unitPrice: '' }];
  }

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
  seedLine,
  submitLabel,
  submitting,
  errorMessage,
  onSubmit,
  onCancel,
}: PurchaseOrderFormProps) {
  const colors = useThemeColors();

  const [supplierId, setSupplierId] = useState<string | null>(order?.supplier?.id ?? null);
  const [supplierName, setSupplierName] = useState<string | null>(order?.supplier?.name ?? null);
  const [lines, setLines] = useState<DraftLine[]>(() => initialLines(order, seedLine));
  const [reference, setReference] = useState(order?.supplierReference ?? '');
  const [notes, setNotes] = useState(order?.notes ?? '');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [touched, setTouched] = useState(false);

  /**
   * Puts a variant on the order, or adds one to the line already there.
   *
   * ADD-OR-INCREMENT, for exactly the reason the sale form does it — lines are
   * keyed by `variantId`, so a second line for the same variant would share a
   * React key and every edit would hit both. Until Phase 9 the picker's
   * exclusion list was the only guard; the scanner has none, and scanning the
   * same carton twice means "order two", not "make a mistake".
   *
   * A non-numeric in-progress quantity counts as zero and the scan takes it to
   * one, rather than refusing a real event over a half-typed field.
   *
   * NOTHING HERE MOVES STOCK. An order is a commitment to a supplier; the goods
   * arrive at receiving, which is a separate operation with its own permission.
   */
  function addOrIncrementLine(picked: PickedVariant): void {
    const attributes = [picked.size, picked.color].filter(
      (part): part is string => part !== undefined && part !== '',
    );

    setLines((current) => {
      // A repeat of something already on the order changes a quantity, not the
      // number of lines, so it is never refused by the ceiling.
      if (
        !current.some((line) => line.variantId === picked.variantId) &&
        current.length >= MAX_LINES
      ) {
        return current;
      }

      if (current.some((line) => line.variantId === picked.variantId)) {
        return current.map((line) => {
          if (line.variantId !== picked.variantId) return line;
          const parsed = /^\d+$/.test(line.quantity.trim())
            ? Number.parseInt(line.quantity.trim(), 10)
            : 0;
          // The price is left alone — it may be a negotiated figure, and a
          // second scan is not a request to restore the catalog default.
          return { ...line, quantity: String(parsed + 1) };
        });
      }

      return [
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
      ];
    });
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
          <View className="flex-row items-center gap-2">
            <ScanButton size="sm" onPress={() => setScannerOpen(true)} />
            <Button
              label="Add item"
              size="sm"
              variant="outline"
              leftIcon="add"
              onPress={() => setPickerOpen(true)}
            />
          </View>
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
        onPick={addOrIncrementLine}
        excludeVariantIds={lines.map((line) => line.variantId)}
      />

      {/* A sheet, not a route — the draft order stays mounted behind it. */}
      <ScannerSheet
        visible={scannerOpen}
        onClose={() => setScannerOpen(false)}
        context="purchase"
        onScanned={(lookup) => {
          if (!isOperable(lookup)) return;
          addOrIncrementLine(toPickedVariant(lookup));
        }}
        renderResult={(state) => (
          <ScannedOrderLine
            lookup={state.lookup}
            quantity={
              lines.find((line) => line.variantId === state.lookup.variant.id)?.quantity ?? '1'
            }
          />
        )}
      />
    </View>
  );
}

/**
 * The scanner's answer, in the shape the order form already accepts.
 *
 * The PURCHASE price, not the selling price — this is the figure the company
 * pays, and `effectivePurchasePricePaise` is the server's resolution of
 * override-or-base. It mirrors `VariantPicker`, which is the only other way a
 * line gets created, so both paths prefill identically.
 */
function toPickedVariant(lookup: BarcodeLookup): PickedVariant {
  const picked: PickedVariant = {
    variantId: lookup.variant.id,
    sku: lookup.variant.sku,
    articleNo: lookup.product.articleNo,
    articleName: lookup.product.articleName,
    purchasePricePaise: lookup.variant.effectivePurchasePricePaise,
  };
  if (lookup.variant.size !== undefined) picked.size = lookup.variant.size;
  if (lookup.variant.color !== undefined) picked.color = lookup.variant.color;
  return picked;
}

/** What the scanner shows after a scan lands on an order. Small, and it does
 *  not interrupt — the next carton is already in the other hand. */
function ScannedOrderLine({ lookup, quantity }: { lookup: BarcodeLookup; quantity: string }) {
  if (!isOperable(lookup)) {
    return (
      <View className="gap-1 px-gutter py-4">
        <Text variant="subheading">{describeScan(lookup)}</Text>
        <Text variant="bodySm" tone="destructive">
          This item is inactive and cannot be ordered, so it was not added.
        </Text>
      </View>
    );
  }

  return (
    <View className="flex-row items-center justify-between gap-3 px-gutter py-4">
      <View className="flex-1 gap-0.5">
        <Text variant="subheading" numberOfLines={1}>
          {describeScan(lookup)}
        </Text>
        <Text variant="caption" tone="subtle" numberOfLines={1}>
          {lookup.variant.sku}
        </Text>
      </View>
      <View className="items-end">
        <Text variant="caption" tone="subtle">
          On this order
        </Text>
        <Text variant="title" weight="semibold" tone="success">
          {quantity}
        </Text>
      </View>
    </View>
  );
}
