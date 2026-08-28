import Ionicons from '@expo/vector-icons/Ionicons';
import { useMemo, useState } from 'react';
import { View } from 'react-native';

import { RefreshNotice, UnknownResultNotice } from '@/components/feedback';
import { TextInput } from '@/components/form';
import { Badge, Button, Card, Divider, Text } from '@/components/ui';
import { LOCATION_LABEL, useIdempotencyKey, type InventoryLocation } from '@/features/inventory';
import { LocationChips } from '@/features/inventory';
import { unknownResultAdvice } from '@/lib/api';
import { formatQuantity } from '@/lib/format';
import { useMutationGate } from '@/lib/network';
import { useSingleSubmit } from '@/lib/use-single-submit';
import { useThemeColors } from '@/lib/theme';

import { getPurchasingErrorMessage, isDefinitelyUnapplied } from './purchasing-errors';
import { variantLabel, variantSubLabel } from './purchase-status';
import type { PurchaseOrderDetail, ReceivingResult } from './types';
import { useReceivePurchaseOrder } from './use-purchasing';

const ICON_SIZE = 44;

export interface ReceiveFormProps {
  order: PurchaseOrderDetail;
  onDone: () => void;
}

interface LineEntry {
  itemId: string;
  label: string;
  subLabel: string;
  ordered: number;
  received: number;
  remaining: number;
  /** As typed. A string so a half-entered value is a valid intermediate state. */
  entered: string;
}

/** Only whole non-negative numbers — a count of physical things. */
function parseQuantity(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return 0;
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Receiving goods against a purchase order.
 *
 * THE HIGHEST-IMPACT SCREEN IN THIS MODULE: confirming here moves real stock and
 * writes an immutable ledger entry. Three things follow from that.
 *
 * 1. A CONFIRMATION STEP. The summary is a separate screen state reached by an
 *    explicit tap, not a dialog that appears under a thumb already travelling
 *    toward a button.
 * 2. THE BUTTON DISABLES WHILE IN FLIGHT, so a double tap cannot submit twice.
 * 3. ONE IDEMPOTENCY KEY PER INTENT, minted when the form mounts and held across
 *    every retry — so the retry after a timeout replays instead of receiving the
 *    delivery a second time.
 *
 * REMAINING QUANTITIES COME FROM THE ORDER the server just returned, and the
 * server re-validates every one of them. Nothing here is a security control.
 */
export function ReceiveForm({ order, onDone }: ReceiveFormProps) {
  const colors = useThemeColors();

  const [location, setLocation] = useState<InventoryLocation | null>('GODOWN');
  const [notes, setNotes] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<ReceivingResult | null>(null);

  const outstanding = useMemo(
    () =>
      order.items
        .filter((item) => item.remainingQuantity > 0)
        .map<LineEntry>((item) => ({
          itemId: item.id,
          label: variantLabel(item.variant),
          subLabel: variantSubLabel(item.variant),
          ordered: item.orderedQuantity,
          received: item.receivedQuantity,
          remaining: item.remainingQuantity,
          entered: '',
        })),
    [order.items],
  );

  const [entries, setEntries] = useState<LineEntry[]>(outstanding);

  const mutation = useReceivePurchaseOrder();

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
  const idempotency = useIdempotencyKey('receive');

  function setQuantity(itemId: string, value: string): void {
    setEntries((current) =>
      current.map((entry) => (entry.itemId === itemId ? { ...entry, entered: value } : entry)),
    );
  }

  function fillAll(): void {
    setEntries((current) =>
      current.map((entry) => ({ ...entry, entered: String(entry.remaining) })),
    );
  }

  const parsed = entries.map((entry) => ({ entry, quantity: parseQuantity(entry.entered) }));
  const invalid = parsed.find(
    ({ entry, quantity }) => quantity === null || quantity > entry.remaining,
  );
  const selected = parsed.filter(({ quantity }) => quantity !== null && quantity > 0);

  const validationError =
    location === null
      ? 'Choose where the goods are going.'
      : invalid !== undefined
        ? invalid.quantity === null
          ? 'Enter whole numbers only.'
          : `Only ${String(invalid.entry.remaining)} remain on "${invalid.entry.label}".`
        : selected.length === 0
          ? null
          : null;

  const canContinue =
    location !== null &&
    invalid === undefined &&
    selected.length > 0 &&
    gate.canSubmit &&
    !mutation.isPending;

  function submit(): void {
    if (!canContinue || location === null) return;
    if (!single.begin()) return;

    mutation.mutate(
      {
        orderId: order.id,
        location,
        lines: selected.map(({ entry, quantity }) => ({
          purchaseOrderItem: entry.itemId,
          quantity: quantity!,
        })),
        idempotencyKey: idempotency.current,
        ...(notes.trim() === '' ? {} : { notes: notes.trim() }),
      },
      {
        onSuccess: (received) => {
          setResult(received);
          // A committed delivery ends this intent. Renewing means a further
          // receipt from the same screen is a genuinely new one rather than a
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
    const fullyReceived = result.order.status === 'RECEIVED';

    return (
      <View className="gap-4 px-gutter py-4">
        <View className="items-center gap-2 py-4">
          <Ionicons name="checkmark-circle" size={ICON_SIZE} color={colors.success} />
          <Text variant="title" weight="semibold">
            {result.replayed ? 'Already recorded' : 'Receipt completed'}
          </Text>
          {/*
            The replay case is stated plainly rather than dressed up as a second
            success. Somebody who tapped twice needs to know the stock moved
            once, and a screen that said "completed" both times would teach them
            it moved twice.
          */}
          <Text variant="bodySm" tone="muted" className="text-center">
            {result.replayed
              ? 'This delivery had already been submitted, so nothing changed. The original receipt is shown below.'
              : `${formatQuantity(result.receipt.totalQuantity)} added to ${LOCATION_LABEL[result.receipt.location]}.`}
          </Text>
          <Text
            variant="bodySm"
            weight="medium"
            tone={fullyReceived ? 'success' : 'warning'}
            className="text-center"
          >
            {fullyReceived
              ? `${result.order.purchaseOrderNumber} is now fully received.`
              : `${result.order.purchaseOrderNumber} is partially received — ${String(
                  result.order.totalOrderedQuantity - result.order.totalReceivedQuantity,
                )} still outstanding.`}
          </Text>
        </View>

        <Card padding="md" className="gap-3">
          <Text variant="label" weight="semibold" tone="muted">
            RECEIVED
          </Text>
          {result.receipt.lines.map((line, index) => (
            <View key={line.id} className="gap-1">
              {index === 0 ? null : <Divider />}
              <View className="flex-row items-center justify-between gap-3">
                <Text variant="bodySm" numberOfLines={1} className="flex-1">
                  {variantLabel(line.variant)}
                </Text>
                <Text variant="bodySm" weight="semibold" tone="success">
                  +{line.quantity}
                </Text>
              </View>
            </View>
          ))}
        </Card>

        <Button label="Done" onPress={onDone} fullWidth />
      </View>
    );
  }

  if (entries.length === 0) {
    return (
      <View className="gap-4 px-gutter py-6">
        <Text variant="body" tone="muted" className="text-center">
          Everything on this purchase order has already been received.
        </Text>
        <Button label="Back" variant="ghost" onPress={onDone} fullWidth />
      </View>
    );
  }

  /* ---------------------------------------------------------------- */
  /* Confirmation                                                     */
  /* ---------------------------------------------------------------- */

  if (confirming && location !== null) {
    return (
      <View className="gap-4 px-gutter py-4">
        <View className="gap-1">
          <Text variant="title" weight="semibold">
            Confirm receipt
          </Text>
          <Text variant="bodySm" tone="muted">
            {order.purchaseOrderNumber} · {order.supplier?.name ?? 'Unknown supplier'}
          </Text>
        </View>

        <Card padding="md" className="gap-3">
          {selected.map(({ entry, quantity }, index) => (
            <View key={entry.itemId} className="gap-1">
              {index === 0 ? null : <Divider />}
              <View className="flex-row items-start justify-between gap-3">
                <View className="flex-1 gap-0.5">
                  <Text variant="bodySm" numberOfLines={2}>
                    {entry.label}
                  </Text>
                  <Text variant="caption" tone="subtle" numberOfLines={1}>
                    {entry.received + quantity!} of {entry.ordered} after this
                  </Text>
                </View>
                <Text variant="body" weight="semibold">
                  {quantity}
                </Text>
              </View>
            </View>
          ))}

          <Divider />
          <View className="flex-row items-center justify-between">
            <Text variant="bodySm" tone="muted">
              Going to
            </Text>
            <Badge label={LOCATION_LABEL[location]} tone="primary" size="md" />
          </View>
        </Card>

        {mutation.isError ? (
          isDefinitelyUnapplied(mutation.error) ? (
            <Card padding="md" className="gap-1">
              <Text variant="bodySm" tone="destructive" weight="semibold">
                {getPurchasingErrorMessage(mutation.error)}
              </Text>
              <Text variant="caption" tone="muted">
                No stock was changed. You can safely try again.
              </Text>
            </Card>
          ) : (
            // NOT "failed". The server may have booked this delivery in and
            // only the answer was lost — and a receipt recorded twice, or not
            // at all, is a discrepancy nobody can explain a week later.
            //
            // Retrying IS safe, because the idempotency key is held across
            // attempts.
            <UnknownResultNotice operation="receipt" advice={unknownResultAdvice(true)} />
          )
        ) : null}

        {gate.blockedReason === null ? null : (
          <RefreshNotice message={gate.blockedReason} tone="warning" />
        )}

        <Button
          label="Confirm receipt"
          onPress={submit}
          // Disabled while in flight, so a second tap cannot submit a second
          // delivery while the first is still travelling — and disabled with no
          // connection, because a delivery is never recorded on the device.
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
          {order.purchaseOrderNumber}
        </Text>
        <Text variant="bodySm" tone="muted">
          {order.supplier?.name ?? 'Unknown supplier'}
        </Text>
      </View>

      <View className="gap-2">
        <Text variant="label" weight="semibold" tone="muted" className="px-gutter">
          DESTINATION
        </Text>
        <LocationChips value={location} onChange={setLocation} includeAll={false} />
        <Text variant="caption" tone="subtle" className="px-gutter">
          Every unit on this receipt goes to one location. Split deliveries are two receipts.
        </Text>
      </View>

      <View className="gap-3 px-gutter">
        <View className="flex-row items-center justify-between">
          <Text variant="label" weight="semibold" tone="muted">
            QUANTITIES
          </Text>
          <Button label="Receive all" variant="ghost" size="sm" onPress={fillAll} />
        </View>

        {entries.map((entry) => (
          <Card key={entry.itemId} padding="md" className="gap-2">
            <View className="gap-0.5">
              <Text variant="bodySm" weight="medium" numberOfLines={2}>
                {entry.label}
              </Text>
              {entry.subLabel === '' ? null : (
                <Text variant="caption" tone="subtle" numberOfLines={1}>
                  {entry.subLabel}
                </Text>
              )}
            </View>

            <View className="flex-row items-center justify-between gap-3">
              <View className="gap-0.5">
                <Text variant="caption" tone="muted">
                  Ordered {entry.ordered} · Received {entry.received}
                </Text>
                <Text variant="caption" tone="warning" weight="medium">
                  {entry.remaining} remaining
                </Text>
              </View>

              <View className="w-24">
                <TextInput
                  value={entry.entered}
                  onChangeText={(value) => setQuantity(entry.itemId, value)}
                  keyboardType="number-pad"
                  inputMode="numeric"
                  placeholder="0"
                  accessibilityLabel={`Quantity for ${entry.label}`}
                />
              </View>
            </View>
          </Card>
        ))}
      </View>

      <View className="px-gutter">
        <TextInput
          label="Notes (optional)"
          value={notes}
          onChangeText={setNotes}
          placeholder="Delivery note number, condition on arrival"
          multiline
        />
      </View>

      {validationError === null ? null : (
        <Text variant="bodySm" tone="destructive" className="px-gutter">
          {validationError}
        </Text>
      )}

      <View className="gap-2 px-gutter">
        {gate.blockedReason === null ? null : (
          <RefreshNotice message={gate.blockedReason} tone="warning" />
        )}

        <Button
          label="Review receipt"
          onPress={() => setConfirming(true)}
          disabled={!canContinue}
          fullWidth
        />
        <Button label="Cancel" variant="ghost" onPress={onDone} fullWidth />
      </View>
    </View>
  );
}
