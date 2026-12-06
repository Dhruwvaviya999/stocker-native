import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { View } from 'react-native';

import { TextInput } from '@/components/form';
import { Button, Card, Divider, Text } from '@/components/ui';
import { inputToPaise, paiseToInput } from '@/lib/format';
import {
  describeScan,
  isOperable,
  ScanButton,
  ScannerSheet,
  type BarcodeLookup,
} from '@/features/scanner';
import { useThemeColors } from '@/lib/theme';
import { formatVariantLabel } from '@/features/catalog/variant-label';
import {
  groupOrderLines,
  OrderLinesTable,
  parseQuantity,
  type OrderLine,
} from '@/features/purchasing/order-lines-table';

import type { SaleItemInput } from './api';
import { CustomerPicker } from './customer-picker';
import { SaleRateSheet, type RateScope } from './sale-rate-sheet';
import { SaleVariantPicker, type PickedSaleVariant } from './sale-variant-picker';
import type { SaleDetail } from './types';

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

/** "Nike Air Max · 9 · Black · BIG", or the article alone when the variant has no attributes. */
function lineLabel(articleName: string, variantLabel: string): string {
  return variantLabel === '' ? articleName : `${articleName} · ${variantLabel}`;
}

/** A new line for a catalog variant, at the catalog's selling price. */
function lineFromPicked(picked: PickedSaleVariant, quantity: string): OrderLine {
  const variantLabel = formatVariantLabel(picked);
  return {
    variantId: picked.variantId,
    label: lineLabel(picked.articleName, variantLabel),
    variantLabel,
    sku: picked.sku,
    articleNo: picked.articleNo,
    articleName: picked.articleName,
    size: picked.size,
    color: picked.color,
    sizeType: picked.sizeType,
    quantity,
    // Prefilled from the catalog, and changeable: the catalog price is a
    // starting point, not the price this customer was given.
    unitPrice: paiseToInput(picked.sellingPricePaise),
  };
}

function initialLines(sale: SaleDetail | undefined): OrderLine[] {
  if (sale === undefined) return [];

  return sale.items.map((item) => {
    const quantity = String(item.quantity);
    const unitPrice = paiseToInput(item.unitSellingPricePaise);
    if (item.variant === null) {
      return {
        variantId: '',
        label: 'Unknown item',
        variantLabel: '',
        sku: '',
        articleNo: '',
        articleName: 'Unknown item',
        quantity,
        unitPrice,
      };
    }
    const variantLabel = formatVariantLabel(item.variant);
    return {
      variantId: item.variant.variantId,
      label: lineLabel(item.variant.articleName, variantLabel),
      variantLabel,
      sku: item.variant.sku,
      articleNo: item.variant.articleNo,
      articleName: item.variant.articleName,
      size: item.variant.size,
      color: item.variant.color,
      sizeType: item.variant.sizeType,
      quantity,
      unitPrice,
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
 * THE ITEMS ARE A TABLE, grouped by article, the way a basket of sizes is
 * checked. Only quantities are typed.
 *
 * THE PRICE CAN BE CHANGED, and is prefilled from the catalog. A shop gives
 * discounts, and a form that refused to record one would be a form people
 * worked around by recording the wrong sale. The table shows each rate; a tap
 * on it opens `SaleRateSheet`, which can re-price one size or the whole
 * article. Rates are held in rupees and converted to paise on submit;
 * `inputToPaise` is the single conversion point, and nothing here multiplies
 * by 100.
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
  const [lines, setLines] = useState<OrderLine[]>(() => initialLines(sale));
  const [notes, setNotes] = useState(sale?.notes ?? '');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [touched, setTouched] = useState(false);
  // The line whose rate is being changed. Kept after the sheet is closed, so
  // the sheet does not go blank while it slides away.
  const [rateLineId, setRateLineId] = useState<string | null>(null);
  const [rateOpen, setRateOpen] = useState(false);

  /**
   * Puts a variant on the sale, or adds one to the line already there.
   *
   * ADD-OR-INCREMENT, NOT APPEND. Lines are keyed by `variantId` — it is the
   * React key, and what `updateLine` and `removeLine` match on — so two lines
   * for one variant would share a key and every edit would hit both. Until
   * Phase 9 that could not happen, because the only way in was the picker,
   * which greys out what is already on the sale. A scanner has no such guard:
   * scanning the same box twice is not a mistake to be prevented, it is how
   * somebody says "two of these".
   *
   * The quantity is a STRING, because a half-typed value must be a valid
   * intermediate state. So the increment parses first, and treats anything that
   * is not a whole number as 1 rather than as an error — a scan asserts that at
   * least one of the item is present, and refusing to count it because the
   * field currently reads "2." would lose a real event to a formatting detail.
   */
  function addOrIncrementLine(picked: PickedSaleVariant): void {
    setLines((current) => {
      const existing = current.find((line) => line.variantId === picked.variantId);

      // A repeat of something already on the sale is always allowed: it changes
      // a quantity, not the number of lines.
      if (existing === undefined && current.length >= MAX_LINES) return current;

      if (existing !== undefined) {
        return current.map((line) => {
          if (line.variantId !== picked.variantId) return line;
          const parsed = parseQuantity(line.quantity) ?? 0;
          // The PRICE IS LEFT ALONE. It may have been discounted by hand a
          // moment ago, and a second scan of the same item is not a request to
          // put the catalog price back.
          return { ...line, quantity: String(parsed + 1) };
        });
      }

      return [...current, lineFromPicked(picked, '1')];
    });
  }

  function updateLine(variantId: string, patch: Pick<OrderLine, 'quantity'>): void {
    setLines((current) =>
      current.map((line) => (line.variantId === variantId ? { ...line, ...patch } : line)),
    );
  }

  function removeLine(variantId: string): void {
    setLines((current) => current.filter((line) => line.variantId !== variantId));
  }

  const groups = groupOrderLines(lines);
  const rateLine = lines.find((line) => line.variantId === rateLineId);
  // Grouped exactly as the table groups them, so "all sizes" means the sizes
  // shown under the same heading.
  const rateArticleLines =
    groups.find((group) => group.lines.some((line) => line.variantId === rateLineId))?.lines ?? [];

  function openRate(variantId: string): void {
    setRateLineId(variantId);
    setRateOpen(true);
  }

  function applyRate(unitPrice: string, scope: RateScope): void {
    const ids = new Set<string | null>(
      scope === 'article' ? rateArticleLines.map((line) => line.variantId) : [rateLineId],
    );
    setLines((current) =>
      current.map((line) => (ids.has(line.variantId) ? { ...line, unitPrice } : line)),
    );
    setRateOpen(false);
  }

  // In the table's order, so the saved sale lists its lines as the form did.
  const parsedLines = groups
    .flatMap((group) => group.lines)
    .map((line) => ({
      line,
      quantity: parseQuantity(line.quantity),
      pricePaise: inputToPaise(line.unitPrice),
    }));

  const badQuantity = parsedLines.some(({ quantity }) => quantity === null || quantity < 1);
  const badPrice = parsedLines.some(({ pricePaise }) => pricePaise === null);

  const validationError =
    lines.length === 0
      ? 'Add at least one item.'
      : lines.length > MAX_LINES
        ? `A sale can hold at most ${String(MAX_LINES)} different items.`
        : badQuantity
          ? 'Every line needs a whole quantity of at least 1.'
          : badPrice
            ? 'Every line needs a valid rate. Tap a rate to set it.'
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
      </View>

      {/* ----------------------------------------------------------------- */}
      {/* 2. Items                                                           */}
      {/* ----------------------------------------------------------------- */}

      <View className="gap-2">
        <View className="flex-row items-center justify-between">
          <Text variant="label" weight="semibold" tone="muted">
            2 · ITEMS ({lines.length})
          </Text>
          {/*
            Scan sits FIRST and looks primary, because on a counter it is the
            faster of the two by a wide margin — search is the fallback for
            unlabelled stock, not the other way round.
          */}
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
            <Ionicons name="cart-outline" size={28} color={colors.subtle} />
            <Text variant="bodySm" tone="muted" className="text-center">
              No items yet.
            </Text>
          </Card>
        ) : (
          <OrderLinesTable
            lines={lines}
            showErrors={touched}
            onChange={updateLine}
            onRemove={removeLine}
            onRatePress={openRate}
          />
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
        No stock moves until the sale is fulfilled.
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
        onPick={addOrIncrementLine}
        excludeVariantIds={lines.map((line) => line.variantId)}
      />

      <SaleRateSheet
        visible={rateOpen}
        line={rateLine}
        articleLineCount={rateArticleLines.length}
        onApply={applyRate}
        onClose={() => setRateOpen(false)}
      />

      {/*
        A SHEET, not a route. The scanner opens over this form rather than
        navigating away from it, so the lines, the customer and the half-typed
        note are all still here when it closes — and a scan can add an item and
        carry straight on to the next without a navigation in between. That is
        the whole speed argument for scanning a basket.
      */}
      <ScannerSheet
        visible={scannerOpen}
        onClose={() => setScannerOpen(false)}
        context="sale"
        onScanned={(lookup) => {
          // Guarded here as well as in the scanner's own action list: the sale
          // endpoint refuses an inactive variant, and adding a line that can
          // only fail at save would waste everything typed after it.
          if (!isOperable(lookup)) return;
          addOrIncrementLine(toPickedSaleVariant(lookup));
        }}
        renderResult={(state) => (
          <ScannedSaleLine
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
 * The scanner's answer, in the shape the sale form already accepts.
 *
 * Mapped rather than passed through, so the scan path and the picker path
 * converge on ONE function — `addOrIncrementLine` cannot behave differently
 * depending on where the variant came from, because it cannot tell.
 *
 * `effectiveSellingPricePaise` is the server's resolution of override-or-base;
 * recomputing it here would be a second place for a price to be wrong.
 */
function toPickedSaleVariant(lookup: BarcodeLookup): PickedSaleVariant {
  const picked: PickedSaleVariant = {
    variantId: lookup.variant.id,
    sku: lookup.variant.sku,
    articleNo: lookup.product.articleNo,
    articleName: lookup.product.articleName,
    sellingPricePaise: lookup.variant.effectiveSellingPricePaise,
  };
  if (lookup.variant.size !== undefined) picked.size = lookup.variant.size;
  if (lookup.variant.color !== undefined) picked.color = lookup.variant.color;
  picked.sizeType = lookup.variant.sizeType;
  return picked;
}

/**
 * What the scanner shows after a scan lands on a sale.
 *
 * DELIBERATELY SMALL, and it does not stop the scanner. The person is holding
 * the next item; a full result panel with buttons would put a dismissal between
 * every scan. What they need to see is that the right thing was counted and how
 * many there are now.
 */
function ScannedSaleLine({ lookup, quantity }: { lookup: BarcodeLookup; quantity: string }) {
  if (!isOperable(lookup)) {
    return (
      <View className="gap-1 px-gutter py-4">
        <Text variant="subheading">{describeScan(lookup)}</Text>
        <Text variant="bodySm" tone="destructive">
          This item is inactive and cannot be sold, so it was not added.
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
          On this sale
        </Text>
        <Text variant="title" weight="semibold" tone="success">
          {quantity}
        </Text>
      </View>
    </View>
  );
}
