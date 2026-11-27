import Ionicons from '@expo/vector-icons/Ionicons';
import { useMemo, useState } from 'react';
import { View } from 'react-native';

import { RefreshNotice, UnknownResultNotice } from '@/components/feedback';
import { TextInput } from '@/components/form';
import { Badge, Button, Card, Divider, Text } from '@/components/ui';
import {
  LOCATION_LABEL,
  LocationChips,
  useIdempotencyKey,
  type InventoryLocation,
} from '@/features/inventory';
import { unknownResultAdvice } from '@/lib/api';
import { formatQuantity } from '@/lib/format';
import { useMutationGate } from '@/lib/network';
import { useSingleSubmit } from '@/lib/use-single-submit';
import { useThemeColors } from '@/lib/theme';

import { getPurchasingErrorMessage, isDefinitelyUnapplied } from './purchasing-errors';
import { variantLabel, variantSubLabel } from './purchase-status';
import type { PurchaseOrderDetail, PurchaseReturnResult } from './types';
import { useReturnPurchaseOrder } from './use-purchasing';

const ICON_SIZE = 44;

export interface ReturnFormProps {
  order: PurchaseOrderDetail;
  onDone: () => void;
}

interface LineEntry {
  itemId: string;
  label: string;
  subLabel: string;
  received: number;
  returned: number;
  returnable: number;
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
 * Sending received goods back to the supplier against a purchase order.
 *
 * The mirror of `ReceiveForm`, and built the same way because it carries the
 * same weight: confirming here takes real stock OUT of a location and writes a
 * PURCHASE_RETURN ledger entry. So:
 *
 * 1. A CONFIRMATION STEP before anything is sent.
 * 2. THE BUTTON DISABLES WHILE IN FLIGHT, and a synchronous guard stops a double
 *    tap inside one React batch.
 * 3. ONE IDEMPOTENCY KEY PER INTENT, held across retries, so the retry after a
 *    timeout replays instead of returning the goods twice.
 *
 * The per-line limit is the server's `returnableQuantity` (received minus
 * already returned). Whether the chosen location actually HOLDS that stock is
 * the server's call — it answers INSUFFICIENT_STOCK, shown through the error
 * funnel like every other refusal.
 */
export function ReturnForm({ order, onDone }: ReturnFormProps) {
  const colors = useThemeColors();

  const [location, setLocation] = useState<InventoryLocation | null>('GODOWN');
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<PurchaseReturnResult | null>(null);

  const returnable = useMemo(
    () =>
      order.items
        .filter((item) => item.returnableQuantity > 0)
        .map<LineEntry>((item) => ({
          itemId: item.id,
          label: variantLabel(item.variant),
          subLabel: variantSubLabel(item.variant),
          received: item.receivedQuantity,
          returned: item.returnedQuantity,
          returnable: item.returnableQuantity,
          entered: '',
        })),
    [order.items],
  );

  const [entries, setEntries] = useState<LineEntry[]>(returnable);

  const mutation = useReturnPurchaseOrder();
  // Stock is server-authoritative and never queued on the device.
  const gate = useMutationGate();
  const single = useSingleSubmit();
  const idempotency = useIdempotencyKey('purchase-return');

  function setQuantity(itemId: string, value: string): void {
    setEntries((current) =>
      current.map((entry) => (entry.itemId === itemId ? { ...entry, entered: value } : entry)),
    );
  }

  const parsed = entries.map((entry) => ({ entry, quantity: parseQuantity(entry.entered) }));
  const invalid = parsed.find(
    ({ entry, quantity }) => quantity === null || quantity > entry.returnable,
  );
  const selected = parsed.filter(({ quantity }) => quantity !== null && quantity > 0);

  const validationError =
    location === null
      ? 'Choose where the goods are leaving from.'
      : invalid !== undefined
        ? invalid.quantity === null
          ? 'Enter whole numbers only.'
          : `Only ${String(invalid.entry.returnable)} can be returned on "${invalid.entry.label}".`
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
        ...(reason.trim() === '' ? {} : { reason: reason.trim() }),
      },
      {
        onSuccess: (returned) => {
          setResult(returned);
          // A committed return ends this intent; a further one is new.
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
            {result.replayed ? 'Already recorded' : 'Return recorded'}
          </Text>
          <Text variant="bodySm" tone="muted" className="text-center">
            {result.replayed
              ? 'This return had already been submitted, so nothing changed. The original is shown below.'
              : `${formatQuantity(result.purchaseReturn.totalQuantity)} sent back to the supplier from ${LOCATION_LABEL[result.purchaseReturn.location]}.`}
          </Text>
        </View>

        <Card padding="md" className="gap-3">
          <Text variant="label" weight="semibold" tone="muted">
            RETURNED
          </Text>
          {result.purchaseReturn.lines.map((line, index) => (
            <View key={line.id} className="gap-1">
              {index === 0 ? null : <Divider />}
              <View className="flex-row items-center justify-between gap-3">
                <Text variant="bodySm" numberOfLines={1} className="flex-1">
                  {variantLabel(line.variant)}
                </Text>
                <Text variant="bodySm" weight="semibold" tone="destructive">
                  −{line.quantity}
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
          Nothing on this purchase order can be returned — every received unit has already gone
          back.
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
            Confirm return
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
                    {entry.returned + quantity!} of {entry.received} returned after this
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
              Leaving from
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
            // The server may have recorded the return and only the answer was
            // lost. Retrying is safe: the idempotency key is held.
            <UnknownResultNotice
              operation="purchase return"
              advice={unknownResultAdvice(true)}
            />
          )
        ) : null}

        {gate.blockedReason === null ? null : (
          <RefreshNotice message={gate.blockedReason} tone="warning" />
        )}

        <Button
          label="Confirm return"
          variant="destructive"
          onPress={submit}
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
          TAKE FROM
        </Text>
        <LocationChips value={location} onChange={setLocation} includeAll={false} />
        <Text variant="caption" tone="subtle" className="px-gutter">
          Every unit on this return leaves one location. Goods in both places are two returns.
        </Text>
      </View>

      <View className="gap-3 px-gutter">
        <Text variant="label" weight="semibold" tone="muted">
          QUANTITIES
        </Text>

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
                  Received {entry.received} · Returned {entry.returned}
                </Text>
                <Text variant="caption" tone="warning" weight="medium">
                  Up to {entry.returnable} can be returned
                </Text>
              </View>

              <View className="w-24">
                <TextInput
                  value={entry.entered}
                  onChangeText={(value) => setQuantity(entry.itemId, value)}
                  keyboardType="number-pad"
                  inputMode="numeric"
                  placeholder="0"
                  accessibilityLabel={`Return quantity for ${entry.label}`}
                />
              </View>
            </View>
          </Card>
        ))}
      </View>

      <View className="px-gutter">
        <TextInput
          label="Reason (optional)"
          value={reason}
          onChangeText={setReason}
          placeholder="Damaged, wrong size, excess stock"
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
          label="Review return"
          onPress={() => setConfirming(true)}
          disabled={!canContinue}
          fullWidth
        />
        <Button label="Cancel" variant="ghost" onPress={onDone} fullWidth />
      </View>
    </View>
  );
}
