import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { RefreshNotice, UnknownResultNotice } from '@/components/feedback';
import { TextInput } from '@/components/form';
import { Button, Card, Text } from '@/components/ui';
import { formatVariantLabel } from '@/features/catalog/variant-label';
// The module, not the `@/features/purchasing` barrel. That barrel re-exports the
// receive and return forms, which import `@/features/inventory`, and the PO form,
// which imports `@/features/scanner` (whose scan result imports inventory too).
// The inventory barrel exports this file, so going through the purchasing barrel
// makes a require cycle at app start. Importing `@/features/scanner` here would too.
import { VariantPicker, type PickedVariant } from '@/features/purchasing/variant-picker';
import { normalizeError, unknownResultAdvice } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useMutationGate } from '@/lib/network';
import { useThemeColors } from '@/lib/theme';
import { useSingleSubmit } from '@/lib/use-single-submit';

import {
  getStockErrorMessage,
  isDefinitelyUnapplied,
  parseInsufficientStock,
} from './stock-errors';
import { itemCountLabel } from './transfer-display';
import { LOCATION_LABEL, type InventoryLocation, type StockMutationResult } from './types';
import { useIdempotencyKey, useStockTransferBatch, useVariantPositions } from './use-inventory';

const REMOVE_ICON_SIZE = 22;
const MAX_LINES = 100;

/** Only two locations exist, so a direction is the whole choice. */
const DIRECTIONS: readonly { from: InventoryLocation; to: InventoryLocation }[] = [
  { from: 'GODOWN', to: 'SHOP' },
  { from: 'SHOP', to: 'GODOWN' },
];

interface DraftLine {
  variantId: string;
  name: string;
  attributes: string;
  /**
   * Name and variant together, "Nike Air Max · 9 · Black · BIG". What a screen
   * reader and an error name the line by: two sizes of one article are two
   * lines, and the name alone reads the same for both.
   */
  label: string;
  sku: string;
  quantityText: string;
}

/** A whole number of at least 1, or null. */
function parseLineQuantity(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 10);
  return value >= 1 ? value : null;
}

interface LineRowProps {
  line: DraftLine;
  index: number;
  from: InventoryLocation;
  /** The server said this line was short: what it reported. */
  shortfall: { available: number } | null;
  disabled: boolean;
  onQuantity: (text: string) => void;
  onRemove: () => void;
}

/**
 * One line. Reads its own availability at the source, so a person sees "8 at
 * Godown" before typing 10 — the server's guard is still the authority.
 */
function LineRow({ line, index, from, shortfall, disabled, onQuantity, onRemove }: LineRowProps) {
  const colors = useThemeColors();
  const positions = useVariantPositions(line.variantId);
  const available =
    positions.data?.find((position) => position.location === from)?.quantity ?? 0;
  const quantity = parseLineQuantity(line.quantityText);
  // Figures already fetched stay up through a failed refresh; only a line that
  // never got an answer says it could not check.
  const over = positions.data !== undefined && quantity !== null && quantity > available;

  return (
    <View className={cn('gap-2 px-4 py-3', index > 0 && 'border-t border-border')}>
      <View className="flex-row items-start gap-2">
        <View className="flex-1 gap-0.5">
          <Text variant="body" weight="medium" numberOfLines={1}>
            {line.name}
          </Text>
          <Text variant="caption" tone="subtle" numberOfLines={1}>
            {line.attributes === '' ? line.sku : `${line.attributes} · ${line.sku}`}
          </Text>
          <Text variant="caption" tone={over ? 'destructive' : 'muted'}>
            {positions.data !== undefined
              ? `${String(available)} at ${LOCATION_LABEL[from]}`
              : positions.isError
                ? `Couldn't check ${LOCATION_LABEL[from]}`
                : `Checking ${LOCATION_LABEL[from]}…`}
          </Text>
        </View>
        <Pressable
          onPress={onRemove}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={`Remove ${line.label}`}
          hitSlop={12}
          className="active:opacity-60"
        >
          <Ionicons name="close-circle-outline" size={REMOVE_ICON_SIZE} color={colors.subtle} />
        </Pressable>
      </View>

      <TextInput
        label="Quantity"
        // Named per line, size included: `TextInput` falls back to `label`, and
        // two sizes of one article would otherwise announce the same field.
        accessibilityLabel={`Quantity for ${line.label}`}
        value={line.quantityText}
        onChangeText={onQuantity}
        keyboardType="number-pad"
        inputMode="numeric"
        placeholder="0"
        editable={!disabled}
      />

      {shortfall === null ? null : (
        <Text variant="bodySm" tone="destructive">
          {`Only ${String(shortfall.available)} at ${LOCATION_LABEL[from]}. Lower this quantity.`}
        </Text>
      )}
    </View>
  );
}

export interface TransferBatchFormProps {
  /** Called with the result once the transfer is recorded. */
  onDone: (result: StockMutationResult) => void;
  /**
   * Opens the transfers list. Offered when an earlier attempt from this form
   * turns out to have been recorded, so the person can see what moved.
   */
  onViewTransfers?: () => void;
}

/**
 * Several items between the shop and the godown as ONE transfer, under one
 * number. All lines land or none do; a short line is pointed at, not guessed.
 */
export function TransferBatchForm({ onDone, onViewTransfers }: TransferBatchFormProps) {
  const colors = useThemeColors();
  const [direction, setDirection] = useState(0);
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [reason, setReason] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);

  const mutation = useStockTransferBatch();
  const idempotency = useIdempotencyKey('transfer-batch');
  const single = useSingleSubmit();
  const gate = useMutationGate();

  const { from, to } = DIRECTIONS[direction] ?? { from: 'GODOWN' as const, to: 'SHOP' as const };
  const quantities = lines.map((line) => parseLineQuantity(line.quantityText));
  const allValid = lines.length > 0 && quantities.every((quantity) => quantity !== null);
  const total = quantities.reduce<number>((sum, quantity) => sum + (quantity ?? 0), 0);
  const busy = mutation.isPending;

  const shortfall = mutation.isError ? parseInsufficientStock(normalizeError(mutation.error)) : null;
  // The line the server named, if it is one on this form. Only then is there
  // an item above to fix.
  const shortLine =
    shortfall !== null && shortfall.line !== null ? lines[shortfall.line] : undefined;

  /*
   * The key this form holds was already spent by an earlier attempt whose
   * answer was lost: that attempt WAS recorded, and this send was refused for
   * not matching it. Stock moved once, so "nothing was moved" would be false.
   */
  const keyReused =
    mutation.isError && normalizeError(mutation.error).code === 'IDEMPOTENCY_KEY_REUSED';

  /*
   * An edit clears a DEFINITE refusal, which no longer describes the form. The
   * key is kept until a transfer commits, like every stock form: if an earlier
   * attempt's answer was lost and it did commit, resending a changed form under
   * the same key is refused by the server rather than moving stock twice.
   *
   * Not that refusal, though: an edit does not undo the earlier transfer, and
   * the warning about it stays until the person acts on it.
   */
  function changed(): void {
    if (mutation.isError && isDefinitelyUnapplied(mutation.error) && !keyReused) mutation.reset();
  }

  function addLine(picked: PickedVariant): void {
    setPickerOpen(false);
    changed();
    const name = picked.articleName === '' ? picked.sku : picked.articleName;
    const attributes = formatVariantLabel(picked);
    setLines((current) => [
      ...current,
      {
        variantId: picked.variantId,
        name,
        attributes,
        label: attributes === '' ? name : `${name} · ${attributes}`,
        sku: picked.sku,
        quantityText: '',
      },
    ]);
  }

  function submit(): void {
    if (!allValid || busy || !gate.canSubmit) return;
    if (!single.begin()) return;

    const trimmedReason = reason.trim();
    mutation.mutate(
      {
        fromLocation: from,
        toLocation: to,
        lines: lines.map((line, index) => ({
          variant: line.variantId,
          quantity: quantities[index] ?? 0,
        })),
        ...(trimmedReason === '' ? {} : { reason: trimmedReason }),
        idempotencyKey: idempotency.current,
      },
      {
        onSuccess: (result) => {
          idempotency.renew();
          onDone(result);
        },
        onSettled: () => {
          single.end();
        },
      },
    );
  }

  return (
    <View className="gap-5 px-gutter py-4">
      <View className="gap-2">
        <Text variant="label" tone="muted" weight="semibold" className="uppercase">
          Direction
        </Text>
        <View className="flex-row gap-2" accessibilityRole="radiogroup">
          {DIRECTIONS.map((option, index) => {
            const selected = index === direction;
            const label = `${LOCATION_LABEL[option.from]} → ${LOCATION_LABEL[option.to]}`;
            return (
              <Pressable
                key={label}
                onPress={() => {
                  if (index === direction) return;
                  changed();
                  setDirection(index);
                }}
                disabled={busy}
                accessibilityRole="radio"
                accessibilityLabel={label}
                accessibilityState={{ selected, checked: selected }}
                className={cn(
                  'min-h-touch-min flex-1 items-center justify-center rounded-full border px-3 py-2',
                  selected ? 'border-primary bg-primary-subtle' : 'border-border-strong',
                  'active:opacity-70',
                )}
              >
                <Text variant="bodySm" weight={selected ? 'semibold' : 'regular'}>
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View className="gap-2">
        <Text variant="label" tone="muted" weight="semibold" className="uppercase">
          Items
        </Text>
        {lines.length === 0 ? (
          <Text variant="bodySm" tone="muted">
            Add every article and size going in this delivery. They are moved together, under one
            transfer number.
          </Text>
        ) : (
          <Card variant="outlined" padding="none" className="overflow-hidden">
            {lines.map((line, index) => (
              <LineRow
                key={line.variantId}
                line={line}
                index={index}
                from={from}
                shortfall={shortfall !== null && shortfall.line === index ? shortfall : null}
                disabled={busy}
                onQuantity={(text) => {
                  changed();
                  setLines((current) =>
                    current.map((entry) =>
                      entry.variantId === line.variantId ? { ...entry, quantityText: text } : entry,
                    ),
                  );
                }}
                onRemove={() => {
                  changed();
                  setLines((current) => current.filter((entry) => entry.variantId !== line.variantId));
                }}
              />
            ))}
          </Card>
        )}
        <Button
          label="Add item"
          variant="outline"
          fullWidth
          leftIcon="add"
          disabled={busy || lines.length >= MAX_LINES}
          onPress={() => setPickerOpen(true)}
        />
      </View>

      <TextInput
        label="Reason (optional)"
        value={reason}
        onChangeText={(text) => {
          changed();
          setReason(text);
        }}
        placeholder="Add a note"
        multiline
        editable={!busy}
      />

      {lines.length > 0 ? (
        <Card padding="md" className="gap-1">
          <Text variant="label" weight="semibold" tone="muted">
            SUMMARY
          </Text>
          <Text variant="body">
            {`${String(total)} units · ${itemCountLabel(lines.length)} · ${LOCATION_LABEL[from]} → ${LOCATION_LABEL[to]}`}
          </Text>
          {allValid ? null : (
            <Text variant="caption" tone="destructive">
              Enter a quantity of at least 1 for every item.
            </Text>
          )}
        </Card>
      ) : null}

      {mutation.isError ? (
        keyReused ? (
          <View accessibilityRole="alert" className="gap-2 rounded-md bg-warning-subtle p-4">
            <View className="flex-row items-center gap-2">
              <Ionicons name="alert-circle" size={16} color={colors.warning} />
              <Text variant="bodySm" weight="semibold" tone="warning">
                An earlier attempt was recorded
              </Text>
            </View>
            <Text variant="caption" tone="muted">
              An earlier attempt from this screen was already recorded before the connection
              dropped. Check Transfers before moving anything else.
            </Text>
            <View className="flex-row flex-wrap gap-2">
              {onViewTransfers === undefined ? null : (
                <Button
                  label="Open transfers"
                  variant="outline"
                  size="sm"
                  onPress={onViewTransfers}
                />
              )}
              <Button
                label="Send as a new transfer"
                variant="ghost"
                size="sm"
                onPress={() => {
                  // The person has checked and wants a SECOND transfer. The
                  // held key belongs to the one already recorded, so this
                  // intent gets its own; the next tap sends it.
                  idempotency.renew();
                  mutation.reset();
                }}
                accessibilityHint="Lets this form be sent again as a separate transfer"
              />
            </View>
          </View>
        ) : isDefinitelyUnapplied(mutation.error) ? (
          <Card padding="md" className="gap-1">
            <Text variant="bodySm" tone="destructive" weight="semibold">
              {shortLine === undefined
                ? getStockErrorMessage(mutation.error)
                : `${shortLine.label}: ${getStockErrorMessage(mutation.error)}`}
            </Text>
            <Text variant="caption" tone="muted">
              {shortLine === undefined
                ? 'Nothing was moved. You can safely try again.'
                : 'Nothing was moved. Fix the item above and try again.'}
            </Text>
          </Card>
        ) : (
          <UnknownResultNotice operation="transfer" advice={unknownResultAdvice(true)} />
        )
      ) : null}

      {gate.blockedReason === null ? null : (
        <RefreshNotice message={gate.blockedReason} tone="warning" />
      )}

      <Button
        label="Transfer items"
        onPress={submit}
        disabled={!allValid || !gate.canSubmit || busy}
        loading={busy}
        fullWidth
        accessibilityHint="Moves every item listed, together, under one transfer number"
      />

      <VariantPicker
        visible={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onPick={addLine}
        excludeVariantIds={lines.map((line) => line.variantId)}
        addedLabel="Added"
        emptyDescription="Add products to the catalog before moving stock."
      />
    </View>
  );
}
