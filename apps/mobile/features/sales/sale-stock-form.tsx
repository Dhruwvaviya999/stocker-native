import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { View } from 'react-native';

import { RefreshNotice, UnknownResultNotice } from '@/components/feedback';
import { TextInput } from '@/components/form';
import { Badge, Button, Card, Divider, Text } from '@/components/ui';
import {
  LOCATION_LABEL,
  LocationChips,
  useIdempotencyKey,
  useVariantPositions,
  type InventoryLocation,
} from '@/features/inventory';
import { formatPaise } from '@/features/catalog/money';
import { unknownResultAdvice } from '@/lib/api';
import { useMutationGate } from '@/lib/network';
import { useSingleSubmit } from '@/lib/use-single-submit';
import { useThemeColors } from '@/lib/theme';

import { customerLabel, variantLabel, variantSubLabel } from './sale-status';
import { canRetryWithSameKey, getSalesErrorMessage, isDefinitelyUnapplied } from './sales-errors';
import type { SaleDetail, SaleStockResult } from './types';
import { useFulfilSale, useReturnSale } from './use-sales';

const ICON_SIZE = 44;

export type SaleStockMode = 'fulfil' | 'return';

export interface SaleStockFormProps {
  sale: SaleDetail;
  mode: SaleStockMode;
  onDone: () => void;
}

/** Everything that differs between issuing goods and taking them back. */
const COPY = {
  fulfil: {
    title: 'Confirm fulfilment',
    action: 'Fulfil sale',
    review: 'Review fulfilment',
    destinationLabel: 'TAKING STOCK FROM',
    destinationHint:
      'Every unit on this sale leaves one location. Splitting a sale across the shop and the godown is not supported.',
    doneTitle: 'Sale fulfilled',
    replayTitle: 'Already fulfilled',
    replayBody:
      'This fulfilment had already been submitted, so nothing changed. The original is shown below.',
    notesPlaceholder: 'Who collected it, delivery note number',
    sign: '-',
  },
  return: {
    title: 'Confirm return',
    action: 'Return sale',
    review: 'Review return',
    destinationLabel: 'PUTTING STOCK BACK INTO',
    destinationHint:
      'Every unit comes back to one location. It need not be the one the goods left from.',
    doneTitle: 'Sale returned',
    replayTitle: 'Already returned',
    replayBody:
      'This return had already been submitted, so nothing changed. The original is shown below.',
    notesPlaceholder: 'Reason for the return, condition of the goods',
    sign: '+',
  },
} as const;

/**
 * What is on the shelf for one line, at the chosen location.
 *
 * Its own component because it needs a hook per variant, and a hook cannot go in
 * a loop. A sale has a handful of lines, so a handful of small queries is the
 * honest cost of showing somebody whether this is going to work before they tap.
 *
 * ADVISORY ONLY. The number is read now and the stock is decremented later,
 * under a filter that re-checks it — so this can be out of date by the time the
 * button is pressed, and the server is what decides.
 */
function LineAvailability({
  variantId,
  location,
  needed,
}: {
  variantId: string;
  location: InventoryLocation;
  needed: number;
}) {
  const positions = useVariantPositions(variantId);

  if (positions.isPending) {
    return (
      <Text variant="caption" tone="subtle">
        Checking stock…
      </Text>
    );
  }

  if (positions.isError || positions.data === undefined) {
    // Silent rather than alarming: failing to read a hint is not a reason to
    // tell somebody their sale is in trouble.
    return null;
  }

  const available =
    positions.data.find((position) => position.location === location)?.quantity ?? 0;
  const short = available < needed;

  return (
    <Text
      variant="caption"
      tone={short ? 'destructive' : 'muted'}
      weight={short ? 'medium' : 'regular'}
    >
      {available} at {LOCATION_LABEL[location]}
      {short ? ` — ${String(needed - available)} short` : ''}
    </Text>
  );
}

/**
 * Fulfilling a sale, or taking one back.
 *
 * THE HIGHEST-IMPACT SCREEN IN THIS MODULE: confirming here moves real stock and
 * writes an immutable ledger entry. Four things follow from that.
 *
 * 1. A CONFIRMATION STEP. The summary is a separate screen state reached by an
 *    explicit tap, not a dialog that appears under a thumb already travelling
 *    toward a button.
 * 2. THE BUTTON DISABLES WHILE IN FLIGHT, so a double tap cannot submit twice.
 * 3. ONE IDEMPOTENCY KEY PER INTENT, minted when the form mounts and held across
 *    every retry — so the retry after a timeout replays instead of issuing the
 *    goods a second time.
 * 4. THE WHOLE SALE MOVES, or none of it. There are no per-line quantities here
 *    because the server accepts none: Phase 7 fulfils and returns a sale whole,
 *    and a form offering a subset would be promising something that does not
 *    exist.
 *
 * ONE FORM for both directions. They differ in wording, in an arrow, and in
 * which endpoint they call; everything that makes this screen careful — the
 * confirmation, the key, the honest replay — is identical, and two copies of it
 * would be two places for that care to rot.
 */
export function SaleStockForm({ sale, mode, onDone }: SaleStockFormProps) {
  const colors = useThemeColors();
  const copy = COPY[mode];

  // Fulfilment defaults to the shop, where a counter sale is actually served;
  // a return defaults to the godown, where goods coming back are put away.
  const [location, setLocation] = useState<InventoryLocation | null>(
    mode === 'fulfil' ? 'SHOP' : 'GODOWN',
  );
  const [notes, setNotes] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<SaleStockResult | null>(null);

  const fulfil = useFulfilSale();
  const takeBack = useReturnSale();
  const mutation = mode === 'fulfil' ? fulfil : takeBack;

  /*
   * Stock is server-authoritative and is NEVER queued on the device. When the
   * app already knows a request cannot arrive, the button says so instead of
   * accepting a tap it would have to disown later — see `useMutationGate`.
   */
  const gate = useMutationGate();

  /*
   * Two taps inside one React batch both see `isPending === false`, so the
   * disabled button and the pending guard cannot stop the second on their own.
   * This ref flips synchronously, before React is asked anything.
   */
  const single = useSingleSubmit();

  const idempotency = useIdempotencyKey(mode === 'fulfil' ? 'fulfil' : 'return');

  const totalQuantity = sale.items.reduce((sum, item) => sum + item.quantity, 0);

  function submit(): void {
    if (location === null || mutation.isPending || !gate.canSubmit) return;
    if (!single.begin()) return;

    mutation.mutate(
      {
        saleId: sale.id,
        location,
        idempotencyKey: idempotency.current,
        ...(notes.trim() === '' ? {} : { notes: notes.trim() }),
      },
      {
        onSuccess: (outcome) => {
          setResult(outcome);
          // A committed movement ends this intent. Renewing means a further
          // operation from the same screen is a genuinely new one rather than a
          // replay of the one just recorded.
          idempotency.renew();
        },
        onSettled: () => {
          single.end();
        },
      },
    );
  }

  /* ---------------------------------------------------------------- */
  /* Recorded                                                         */
  /* ---------------------------------------------------------------- */

  if (result !== null) {
    return (
      <View className="gap-4 px-gutter py-4">
        <View className="items-center gap-2 py-4">
          <Ionicons name="checkmark-circle" size={ICON_SIZE} color={colors.success} />
          <Text variant="title" weight="semibold">
            {result.replayed ? copy.replayTitle : copy.doneTitle}
          </Text>
          {/*
            The replay case is stated plainly rather than dressed up as a second
            success. Somebody who tapped twice needs to know the stock moved
            once, and a screen that said "fulfilled" both times would teach them
            it moved twice.
          */}
          <Text variant="bodySm" tone="muted" className="text-center">
            {result.replayed
              ? copy.replayBody
              : `${String(totalQuantity)} unit${totalQuantity === 1 ? '' : 's'} ${
                  mode === 'fulfil' ? 'issued from' : 'returned to'
                } ${LOCATION_LABEL[location ?? 'SHOP']}.`}
          </Text>
          {/*
            The status comes from the SERVER's copy of the sale, not from what we
            asked for — a replayed fulfilment of a since-returned sale correctly
            reads RETURNED here, which is the whole point of showing it.
          */}
          <Text variant="bodySm" weight="medium" tone="success" className="text-center">
            {result.sale.salesOrderNumber} is now {result.sale.status.toLowerCase()}.
          </Text>
        </View>

        <Card padding="md" className="gap-3">
          <Text variant="label" weight="semibold" tone="muted">
            STOCK NOW
          </Text>
          {result.inventory.length === 0 ? (
            <Text variant="bodySm" tone="muted">
              No positions were returned for this operation.
            </Text>
          ) : (
            result.inventory.map((position, index) => {
              const line = sale.items.find((item) => item.variant?.variantId === position.variantId);

              return (
                <View key={position.id} className="gap-1">
                  {index === 0 ? null : <Divider />}
                  <View className="flex-row items-center justify-between gap-3">
                    <Text variant="bodySm" numberOfLines={1} className="flex-1">
                      {variantLabel(line?.variant ?? null)}
                    </Text>
                    <Text variant="bodySm" weight="semibold">
                      {position.quantity} at {LOCATION_LABEL[position.location]}
                    </Text>
                  </View>
                </View>
              );
            })
          )}
        </Card>

        <Button label="Done" onPress={onDone} fullWidth />
      </View>
    );
  }

  /* ---------------------------------------------------------------- */
  /* Confirmation                                                     */
  /* ---------------------------------------------------------------- */

  if (confirming && location !== null) {
    const sameKeyRetry = canRetryWithSameKey(mutation.error);

    return (
      <View className="gap-4 px-gutter py-4">
        <View className="gap-1">
          <Text variant="title" weight="semibold">
            {copy.title}
          </Text>
          <Text variant="bodySm" tone="muted">
            {sale.salesOrderNumber} · {customerLabel(sale.customer)}
          </Text>
        </View>

        <Card padding="md" className="gap-3">
          {sale.items.map((item, index) => (
            <View key={item.id} className="gap-1">
              {index === 0 ? null : <Divider />}
              <View className="flex-row items-start justify-between gap-3">
                <View className="flex-1 gap-0.5">
                  <Text variant="bodySm" numberOfLines={2}>
                    {variantLabel(item.variant)}
                  </Text>
                  {item.variant === null ? null : (
                    <LineAvailability
                      variantId={item.variant.variantId}
                      location={location}
                      needed={item.quantity}
                    />
                  )}
                </View>
                <Text
                  variant="body"
                  weight="semibold"
                  tone={mode === 'fulfil' ? 'destructive' : 'success'}
                >
                  {copy.sign}
                  {item.quantity}
                </Text>
              </View>
            </View>
          ))}

          <Divider />
          <View className="flex-row items-center justify-between">
            <Text variant="bodySm" tone="muted">
              {mode === 'fulfil' ? 'Coming from' : 'Going to'}
            </Text>
            <Badge label={LOCATION_LABEL[location]} tone="primary" size="md" />
          </View>
          <View className="flex-row items-center justify-between">
            <Text variant="bodySm" tone="muted">
              Sale value
            </Text>
            <Text variant="bodySm" weight="semibold">
              {formatPaise(sale.subtotalPaise)}
            </Text>
          </View>
        </Card>

        {mutation.isError ? (
          isDefinitelyUnapplied(mutation.error) ? (
            <Card padding="md" className="gap-1">
              <Text variant="bodySm" tone="destructive" weight="semibold">
                {getSalesErrorMessage(mutation.error)}
              </Text>
              <Text variant="caption" tone="muted">
                No stock was changed.{' '}
                {sameKeyRetry
                  ? 'You can safely try again.'
                  : 'That reference belongs to a different operation — go back and start this one again.'}
              </Text>
            </Card>
          ) : (
            // NOT "failed". The server may have applied this and only the answer
            // was lost, and guessing is wrong about half the time — which for a
            // stock movement means either a count that does not add up or a
            // customer promised something that is not on the shelf.
            <UnknownResultNotice
              operation={copy.action.toLowerCase()}
              advice={unknownResultAdvice(sameKeyRetry)}
            />
          )
        ) : null}

        {gate.blockedReason === null ? null : (
          <RefreshNotice message={gate.blockedReason} tone="warning" />
        )}

        <Button
          label={copy.action}
          onPress={submit}
          variant={mode === 'fulfil' ? 'primary' : 'outline'}
          // Disabled while in flight, so a second tap cannot submit a second
          // movement while the first is still travelling — and disabled with no
          // connection, because stock is never recorded on the device.
          disabled={mutation.isPending || !gate.canSubmit}
          loading={mutation.isPending}
          fullWidth
        />
        <Button
          label="Back"
          variant="ghost"
          onPress={() => setConfirming(false)}
          disabled={mutation.isPending}
          fullWidth
        />
      </View>
    );
  }

  /* ---------------------------------------------------------------- */
  /* Entry                                                            */
  /* ---------------------------------------------------------------- */

  return (
    <View className="gap-5 py-4">
      <View className="gap-1 px-gutter">
        <Text variant="body" weight="semibold">
          {sale.salesOrderNumber}
        </Text>
        <Text variant="bodySm" tone="muted">
          {customerLabel(sale.customer)} · {sale.itemCount} item
          {sale.itemCount === 1 ? '' : 's'} · {totalQuantity} unit
          {totalQuantity === 1 ? '' : 's'}
        </Text>
      </View>

      <View className="gap-2">
        <Text variant="label" weight="semibold" tone="muted" className="px-gutter">
          {copy.destinationLabel}
        </Text>
        <LocationChips value={location} onChange={setLocation} includeAll={false} />
        <Text variant="caption" tone="subtle" className="px-gutter">
          {copy.destinationHint}
        </Text>
      </View>

      <View className="gap-2 px-gutter">
        <Text variant="label" weight="semibold" tone="muted">
          ITEMS
        </Text>
        {sale.items.map((item) => (
          <Card key={item.id} padding="md" className="gap-1">
            <View className="flex-row items-start justify-between gap-3">
              <View className="flex-1 gap-0.5">
                <Text variant="bodySm" weight="medium" numberOfLines={2}>
                  {variantLabel(item.variant)}
                </Text>
                {variantSubLabel(item.variant) === '' ? null : (
                  <Text variant="caption" tone="subtle" numberOfLines={1}>
                    {variantSubLabel(item.variant)}
                  </Text>
                )}
                {item.variant !== null && location !== null && mode === 'fulfil' ? (
                  <LineAvailability
                    variantId={item.variant.variantId}
                    location={location}
                    needed={item.quantity}
                  />
                ) : null}
              </View>
              <Text variant="body" weight="semibold">
                {item.quantity}
              </Text>
            </View>
          </Card>
        ))}
        {/*
          Said plainly, because the absence of quantity fields is the surprise
          here for anybody who has used the receiving screen.
        */}
        <Text variant="caption" tone="subtle">
          The whole sale moves at once. There is no partial {mode === 'fulfil' ? 'fulfilment' : 'return'}.
        </Text>
      </View>

      <View className="px-gutter">
        <TextInput
          label="Notes (optional)"
          value={notes}
          onChangeText={setNotes}
          placeholder={copy.notesPlaceholder}
          multiline
        />
      </View>

      {location === null ? (
        <Text variant="bodySm" tone="destructive" className="px-gutter">
          Choose a location.
        </Text>
      ) : null}

      <View className="gap-2 px-gutter">
        <Button
          label={copy.review}
          onPress={() => setConfirming(true)}
          disabled={location === null}
          fullWidth
        />
        <Button label="Cancel" variant="ghost" onPress={onDone} fullWidth />
      </View>
    </View>
  );
}
