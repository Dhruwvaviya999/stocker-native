import { useMemo, useState } from 'react';
import { View } from 'react-native';

import {
  EmptyState,
  ErrorState,
  LoadingState,
  RefreshNotice,
  UnknownResultNotice,
  useToast,
} from '@/components/feedback';
import { TextInput } from '@/components/form';
import { ConfirmDialog } from '@/components/overlay';
import { Button, Card, Text } from '@/components/ui';
import {
  formatVariantLabel,
  PRODUCT_UNIT_LABEL,
  useProduct,
  type ProductVariant,
} from '@/features/catalog';
import { getUserMessage, normalizeError, unknownResultAdvice } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatQuantity } from '@/lib/format';
import { useMutationGate } from '@/lib/network';
import { useSingleSubmit } from '@/lib/use-single-submit';

import type { OpeningStockLine } from './api';
import { getStockErrorMessage, isDefinitelyUnapplied } from './stock-errors';
import { LOCATION_LABEL, LOCATION_OPTIONS, type InventoryLocation } from './types';
import { useIdempotencyKey, useOpeningStock, useProductPositions } from './use-inventory';

/** The server's limit on the note: the movement reason's 300, less "Opening stock: ". */
const NOTE_MAX_LENGTH = 285;

/** The server's cap on one position. */
const MAX_QUANTITY = 10_000_000;

function slotOf(variantId: string, location: InventoryLocation): string {
  return `${variantId}@${location}`;
}

/** A typed count. Blank is "nothing here"; anything else must be a whole number. */
function parseCount(raw: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) return { ok: false };
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value > MAX_QUANTITY) return { ok: false };
  return { ok: true, value };
}

interface VariantCountRowProps {
  variant: ProductVariant;
  divided: boolean;
  existing: ReadonlyMap<string, number>;
  counts: Readonly<Record<string, string>>;
  invalid: ReadonlySet<string>;
  onChange: (slot: string, text: string) => void;
}

/**
 * One size and colour: a count for each location.
 *
 * A location that already has a position shows what it holds, read-only. It
 * has history, so opening stock there would count the same pairs twice; a
 * correction to it is an adjustment, from the inventory screen.
 */
function VariantCountRow({
  variant,
  divided,
  existing,
  counts,
  invalid,
  onChange,
}: VariantCountRowProps) {
  const label = formatVariantLabel(variant) || variant.sku;
  const stocked = LOCATION_OPTIONS.some((location) => existing.has(slotOf(variant.id, location)));

  return (
    <View className={cn('gap-3 px-4 py-3', divided && 'border-t border-border')}>
      <Text variant="body" weight="medium">
        {label}
      </Text>
      <View className="flex-row gap-3">
        {LOCATION_OPTIONS.map((location) => {
          const slot = slotOf(variant.id, location);
          const held = existing.get(slot);
          return (
            <View key={location} className="flex-1">
              {held === undefined ? (
                <TextInput
                  label={LOCATION_LABEL[location]}
                  keyboardType="number-pad"
                  returnKeyType="next"
                  value={counts[slot] ?? ''}
                  onChangeText={(text) => onChange(slot, text)}
                  error={invalid.has(slot) ? 'Whole number' : undefined}
                  accessibilityLabel={`${label}, ${LOCATION_LABEL[location]}`}
                />
              ) : (
                <TextInput
                  label={LOCATION_LABEL[location]}
                  value={String(held)}
                  editable={false}
                  accessibilityLabel={`${label}, ${LOCATION_LABEL[location]}, ${String(held)} in stock`}
                />
              )}
            </View>
          );
        })}
      </View>
      {stocked ? (
        <Text variant="caption" tone="subtle">
          Already in stock. Change it with an adjustment.
        </Text>
      ) : null}
    </View>
  );
}

export interface OpeningStockFormProps {
  productId: string;
  onDone: () => void;
}

/**
 * Stock already on the shelves, entered for one product in one go: a count for
 * every size and colour at Shop and at Godown, with no supplier.
 *
 * Only positions that have never existed take a count; the server refuses the
 * rest too, so a position stocked by somebody else meanwhile is refused rather
 * than counted twice. Each saved line is an adjustment from 0 with the reason
 * "Opening stock", and all of them land or none do.
 *
 * The idempotency key is held across attempts, like every stock form's: a
 * retry after a lost answer replays rather than counting the stock again.
 */
export function OpeningStockForm({ productId, onDone }: OpeningStockFormProps) {
  const toast = useToast();
  const product = useProduct(productId);
  const positions = useProductPositions(productId);
  const mutation = useOpeningStock();
  const idempotency = useIdempotencyKey('opening-stock');
  // Stock is never queued on the device: see `useMutationGate`.
  const gate = useMutationGate();
  const single = useSingleSubmit();

  const [counts, setCounts] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [confirming, setConfirming] = useState(false);

  /** What each existing position holds. Those take no opening stock. */
  const existing = useMemo(() => {
    const held = new Map<string, number>();
    for (const position of positions.data ?? []) {
      if (position.product !== null) {
        held.set(slotOf(position.product.variantId, position.location), position.quantity);
      }
    }
    return held;
  }, [positions.data]);

  const variants = useMemo(
    () => (product.data?.variants ?? []).filter((variant) => variant.isActive),
    [product.data],
  );

  const { lines, invalid, totals } = useMemo(() => {
    const collected: OpeningStockLine[] = [];
    const bad = new Set<string>();
    const sum: Record<InventoryLocation, number> = { SHOP: 0, GODOWN: 0 };

    for (const variant of variants) {
      for (const location of LOCATION_OPTIONS) {
        const slot = slotOf(variant.id, location);
        if (existing.has(slot)) continue;
        const parsed = parseCount(counts[slot] ?? '');
        if (!parsed.ok) {
          bad.add(slot);
          continue;
        }
        // Blank or 0 is "nothing on that shelf": no line, no position.
        if (parsed.value === null || parsed.value === 0) continue;
        collected.push({ variant: variant.id, location, quantity: parsed.value });
        sum[location] += parsed.value;
      }
    }

    return { lines: collected, invalid: bad, totals: sum };
  }, [variants, existing, counts]);

  if (product.isPending || positions.isPending) {
    return <LoadingState label="Loading stock" />;
  }

  if (product.isError || positions.isError) {
    const error = product.error ?? positions.error;
    return (
      <ErrorState
        description={getUserMessage(normalizeError(error))}
        onRetry={() => {
          void product.refetch();
          void positions.refetch();
        }}
      />
    );
  }

  if (variants.length === 0) {
    return (
      <EmptyState
        icon="layers-outline"
        title="No active variants"
        actionLabel="Back to product"
        onAction={onDone}
      />
    );
  }

  const unit = PRODUCT_UNIT_LABEL[product.data.unit];
  const canSubmit = lines.length > 0 && invalid.size === 0 && gate.canSubmit && !mutation.isPending;

  function save(): void {
    setConfirming(false);
    if (!canSubmit || !single.begin()) return;

    const trimmedNote = note.trim();
    mutation.mutate(
      {
        lines,
        idempotencyKey: idempotency.current,
        ...(trimmedNote === '' ? {} : { note: trimmedNote }),
      },
      {
        onSuccess: (result) => {
          // A committed entry ends this intent; anything after it is new.
          idempotency.renew();
          toast.success(
            result.replayed ? 'Opening stock was already saved' : 'Opening stock saved',
          );
          onDone();
        },
        // Released whatever happened, so a failure can be retried with one
        // tap, safely, because the key is unchanged.
        onSettled: () => {
          single.end();
        },
      },
    );
  }

  return (
    <View className="gap-6 pb-6">
      <Card variant="outlined" padding="none" className="overflow-hidden">
        {variants.map((variant, index) => (
          <VariantCountRow
            key={variant.id}
            variant={variant}
            divided={index > 0}
            existing={existing}
            counts={counts}
            invalid={invalid}
            onChange={(slot, text) => setCounts((current) => ({ ...current, [slot]: text }))}
          />
        ))}
      </Card>

      <View
        accessible
        accessibilityLabel={`Total: ${String(totals.SHOP)} at Shop, ${String(totals.GODOWN)} at Godown`}
        className="flex-row justify-between px-1"
      >
        <Text variant="bodySm" tone="muted" weight="medium">
          Total
        </Text>
        <Text variant="bodySm" weight="semibold">
          {`Shop ${String(totals.SHOP)} · Godown ${String(totals.GODOWN)}`}
        </Text>
      </View>

      <TextInput label="Note" value={note} onChangeText={setNote} maxLength={NOTE_MAX_LENGTH} />

      {mutation.isError ? (
        isDefinitelyUnapplied(mutation.error) ? (
          <Card padding="md" className="gap-1">
            <Text variant="bodySm" tone="destructive" weight="semibold">
              {getStockErrorMessage(mutation.error)}
            </Text>
            <Text variant="caption" tone="muted">
              Nothing was saved. You can safely try again.
            </Text>
          </Card>
        ) : (
          // Not "failed": the server may have saved it and only the answer was
          // lost. Retrying is safe, because the key is held across attempts.
          <UnknownResultNotice operation="opening stock" advice={unknownResultAdvice(true)} />
        )
      ) : null}

      {gate.blockedReason === null ? null : (
        <RefreshNotice message={gate.blockedReason} tone="warning" />
      )}

      <Button
        label="Save opening stock"
        onPress={() => setConfirming(true)}
        disabled={!canSubmit}
        loading={mutation.isPending}
        fullWidth
      />
      <Button label="Cancel" variant="ghost" onPress={onDone} fullWidth />

      <ConfirmDialog
        visible={confirming}
        tone="primary"
        title="Save opening stock?"
        description={
          `${formatQuantity(totals.SHOP, unit)} at Shop and ` +
          `${formatQuantity(totals.GODOWN, unit)} at Godown. ` +
          'After this, changes to these items are adjustments.'
        }
        confirmLabel="Save"
        cancelLabel="Go back"
        loading={mutation.isPending}
        onConfirm={save}
        onCancel={() => setConfirming(false)}
      />
    </View>
  );
}
