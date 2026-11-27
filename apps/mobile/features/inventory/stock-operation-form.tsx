import Ionicons from '@expo/vector-icons/Ionicons';
import { useCallback, useMemo, useState } from 'react';
import { View } from 'react-native';

import { ErrorState, LoadingState, RefreshNotice, UnknownResultNotice } from '@/components/feedback';
import { TextInput } from '@/components/form';
import { Badge, Button, Card, Divider, Text } from '@/components/ui';
import { normalizeError, unknownResultAdvice } from '@/lib/api';
import { useMutationGate } from '@/lib/network';
import { useSingleSubmit } from '@/lib/use-single-submit';
import { useThemeColors } from '@/lib/theme';

import { LocationChips } from './location-chips';
import { StockStateBadge } from './stock-state-badge';
import { formatDelta, MOVEMENT_TYPE_LABEL, movementLocationLabel } from './movement-display';
import {
  OPERATION_CONFIG,
  predictQuantity,
  type OperationKind,
} from './operation-config';
import {
  getStockErrorMessage,
  isDefinitelyUnapplied,
  parseStockCountConflict,
} from './stock-errors';
import {
  useIdempotencyKey,
  useStockAdjust,
  useStockIn,
  useStockOut,
  useStockReturn,
  useStockTransfer,
  useVariantPositions,
} from './use-inventory';
import { LOCATION_LABEL, type Inventory, type InventoryLocation, type StockMutationResult } from './types';

const ICON_SIZE = 22;

export interface StockOperationFormProps {
  kind: OperationKind;
  variantId: string;
  /** Preselects the location the user came from, if any. */
  initialLocation?: InventoryLocation;
  onDone: () => void;
}

/** Only whole non-negative numbers — a count of physical things. */
function parseQuantity(raw: string): number | null {
  if (!/^\d+$/.test(raw.trim())) return null;
  const value = Number.parseInt(raw.trim(), 10);
  return Number.isSafeInteger(value) ? value : null;
}

function quantityAt(positions: readonly Inventory[], location: InventoryLocation | null): number {
  if (location === null) return 0;
  return positions.find((position) => position.location === location)?.quantity ?? 0;
}

/**
 * The one form behind all five stock operations.
 *
 * THE AVAILABILITY FIGURE IS ALWAYS THE SERVER'S. It is refetched on mount
 * rather than passed in from the list the user tapped, because the number on
 * that list was true when the list loaded and this screen is where somebody
 * decides how much to ship.
 *
 * The idempotency key is minted ONCE, when the form mounts, and held across
 * every retry — so the "try again" button after a timeout replays rather than
 * booking the stock twice. It is renewed only after a committed operation.
 */
export function StockOperationForm({
  kind,
  variantId,
  initialLocation,
  onDone,
}: StockOperationFormProps) {
  const colors = useThemeColors();
  const config = OPERATION_CONFIG[kind];

  const positionsQuery = useVariantPositions(variantId);
  const positions = useMemo(() => positionsQuery.data ?? [], [positionsQuery.data]);

  const [location, setLocation] = useState<InventoryLocation | null>(initialLocation ?? null);
  const [toLocation, setToLocation] = useState<InventoryLocation | null>(null);
  const [quantityText, setQuantityText] = useState('');
  const [reason, setReason] = useState('');
  const [submitted, setSubmitted] = useState<StockMutationResult | null>(null);

  const idempotency = useIdempotencyKey(kind);

  const stockInMutation = useStockIn();
  const stockOutMutation = useStockOut();
  const transferMutation = useStockTransfer();
  const adjustMutation = useStockAdjust();
  const returnMutation = useStockReturn();

  // All five hooks are called unconditionally — hooks cannot be called behind a
  // branch — and the right one is selected afterwards.
  //
  // Left as the inferred UNION rather than cast to a common type: only the
  // status fields are read here, and those are identical across all five, while
  // `mutate` is called on the specific hook in `submit` where its input type is
  // known. A cast would have thrown that checking away for nothing.
  const mutation =
    kind === 'stock-in'
      ? stockInMutation
      : kind === 'stock-out'
        ? stockOutMutation
        : kind === 'transfer'
          ? transferMutation
          : kind === 'adjustment'
            ? adjustMutation
            : returnMutation;

  /*
   * Stock is server-authoritative and is NEVER queued on the device. When the
   * app already knows a request cannot arrive, the button says so instead of
   * accepting a tap it would have to disown later — see `useMutationGate`.
   */
  const gate = useMutationGate();

  /*
   * A refused count, with the figures needed to review it. Null for every other
   * kind of failure, which falls through to the ordinary error panel below.
   */
  const countConflict = useMemo(
    () => (mutation.error === null ? null : parseStockCountConflict(normalizeError(mutation.error))),
    [mutation.error],
  );

  /**
   * Fetches the current quantity and clears the refused count.
   *
   * `mutation.reset()` matters as much as the refetch: leaving the error in
   * place would keep the review panel on screen next to figures it no longer
   * describes, which is a worse lie than the stale count it was reporting.
   *
   * The idempotency key is NOT regenerated. The refused request never applied
   * anything — a 409 is decided before any write — so the key is still unspent,
   * and holding it means a genuine retry after a lost response is still safe.
   */
  const onReload = useCallback(async () => {
    mutation.reset();
    setQuantityText('');
    await positionsQuery.refetch();
  }, [mutation, positionsQuery]);

  /*
   * Two taps inside one React batch both see `isPending === false`, so the
   * disabled button and the pending guard cannot stop the second on their own.
   * This ref flips synchronously, before React is asked anything.
   */
  const single = useSingleSubmit();

  const quantity = parseQuantity(quantityText);
  const currentHere = quantityAt(positions, location);
  const currentThere = quantityAt(positions, toLocation);

  const product = positions[0]?.product ?? null;
  const productName = product === null ? 'This item' : product.articleName || product.sku;

  const needsDestination = kind === 'transfer';
  const trimmedReason = reason.trim();

  const validationError = ((): string | null => {
    if (location === null) return 'Choose a location.';
    if (needsDestination && toLocation === null) return 'Choose where the stock is going.';
    if (needsDestination && toLocation === location) {
      return 'Choose two different locations.';
    }
    if (quantityText.trim() === '') return null;
    if (quantity === null) return 'Enter a whole number.';
    if (config.direction !== 'set' && quantity < 1) {
      return 'Enter a quantity of at least 1.';
    }
    if (config.reasonRequired && trimmedReason === '') return 'A reason is required.';
    return null;
  })();

  const canSubmit =
    location !== null &&
    quantity !== null &&
    (config.direction === 'set' || quantity >= 1) &&
    (!needsDestination || (toLocation !== null && toLocation !== location)) &&
    (!config.reasonRequired || trimmedReason !== '') &&
    gate.canSubmit &&
    !mutation.isPending;

  const predicted =
    quantity === null ? null : predictQuantity(config.direction, currentHere, quantity);

  function submit(): void {
    if (!canSubmit || location === null || quantity === null) return;
    if (!single.begin()) return;

    const base = {
      variant: variantId,
      idempotencyKey: idempotency.current,
      ...(trimmedReason === '' ? {} : { reason: trimmedReason }),
    };

    const onSettled = {
      onSuccess: (result: StockMutationResult) => {
        setSubmitted(result);
        // A committed operation ends this intent. The next one gets a new key,
        // so an unchanged form submitted again is a genuinely new movement
        // rather than a replay of the one just recorded.
        idempotency.renew();
      },
      // Released whatever happened, so a failure can be retried with one tap —
      // and, because the key is unchanged, retried safely.
      onSettled: () => {
        single.end();
      },
    };

    switch (kind) {
      case 'stock-in':
        stockInMutation.mutate({ ...base, location, quantity }, onSettled);
        return;
      case 'stock-out':
        stockOutMutation.mutate({ ...base, location, quantity }, onSettled);
        return;
      case 'return':
        returnMutation.mutate({ ...base, location, quantity }, onSettled);
        return;
      case 'transfer':
        if (toLocation === null) return;
        transferMutation.mutate(
          { ...base, fromLocation: location, toLocation, quantity },
          onSettled,
        );
        return;
      case 'adjustment':
        adjustMutation.mutate(
          {
            ...base,
            location,
            physicalQuantity: quantity,
            // The figure this screen SHOWED the person counting. The server
            // refuses if stock has moved since, rather than applying the
            // correction over somebody else's change.
            expectedQuantity: currentHere,
            reason: trimmedReason,
          },
          onSettled,
        );
        return;
    }
  }

  if (positionsQuery.isPending) {
    return <LoadingState label="Checking current stock" />;
  }

  if (positionsQuery.isError) {
    return (
      <ErrorState
        description={getStockErrorMessage(positionsQuery.error)}
        onRetry={() => {
          void positionsQuery.refetch();
        }}
      />
    );
  }

  /* ---------------------------------------------------------------------- */
  /* Recorded                                                               */
  /* ---------------------------------------------------------------------- */

  if (submitted !== null) {
    return (
      <View className="gap-4 px-gutter py-4">
        <View className="items-center gap-2 py-4">
          <Ionicons name="checkmark-circle" size={48} color={colors.success} />
          <Text variant="title" weight="semibold">
            {submitted.replayed ? 'Already recorded' : 'Recorded'}
          </Text>
          {/* The number a person quotes about this transfer later. */}
          {submitted.transfer === undefined || submitted.transfer === null ? null : (
            <Text variant="body" weight="semibold" tone="primary">
              {`Transfer ${submitted.transfer.transferNumber}`}
            </Text>
          )}
          {/*
            The replay case is stated plainly rather than dressed up as a second
            success. Somebody who tapped twice needs to know their stock moved
            once, and a screen that said "Recorded" both times would teach them
            it moved twice.
          */}
          <Text variant="bodySm" tone="muted" className="text-center">
            {submitted.replayed
              ? 'This operation had already been submitted, so nothing changed. The original entry is shown below.'
              : `${config.title} completed for ${productName}.`}
          </Text>
        </View>

        <Card padding="md" className="gap-3">
          <Text variant="label" weight="semibold" tone="muted">
            RESULTING STOCK
          </Text>
          {submitted.inventory.map((position) => {
            /*
             * The BEFORE figure comes from the movement that touched this
             * location, not from what the screen was showing when the form
             * opened. Those can differ — somebody else may have sold one
             * meanwhile — and the ledger's figure is the one that is true.
             */
            const leg = submitted.movements.find(
              (movement) => movement.location === position.location,
            );

            return (
              <View key={position.id} className="gap-1">
                <View className="flex-row items-center justify-between">
                  <Text variant="body">{LOCATION_LABEL[position.location]}</Text>
                  <View className="flex-row items-baseline gap-1.5">
                    {leg === undefined ? null : (
                      <Text variant="bodySm" tone="subtle">
                        {leg.inventoryBefore} →
                      </Text>
                    )}
                    <Text variant="title" weight="semibold">
                      {position.quantity}
                    </Text>
                  </View>
                </View>

                {/*
                  The state AFTER, from the server. This is how somebody learns
                  that the sale they just recorded took the shelf below its
                  reorder point — at the moment they can still act on it, rather
                  than when a notification arrives later.
                */}
                <StockStateBadge
                  state={position.stockState}
                  muted={!position.isReorderEnabled}
                />
              </View>
            );
          })}
        </Card>

        <Card padding="md" className="gap-3">
          <Text variant="label" weight="semibold" tone="muted">
            RECORDED MOVEMENTS
          </Text>
          {submitted.movements.map((movement, index) => (
            <View key={movement.id} className="gap-1">
              {index === 0 ? null : <Divider />}
              <View className="flex-row items-center justify-between">
                <Text variant="bodySm">{MOVEMENT_TYPE_LABEL[movement.type]}</Text>
                <Text variant="bodySm" weight="semibold">
                  {formatDelta(movement)}
                </Text>
              </View>
              <Text variant="caption" tone="subtle">
                {movementLocationLabel(movement)} · {movement.inventoryBefore} →{' '}
                {movement.inventoryAfter}
              </Text>
            </View>
          ))}
        </Card>

        <Button label="Done" onPress={onDone} fullWidth />
      </View>
    );
  }

  /* ---------------------------------------------------------------------- */
  /* Form                                                                   */
  /* ---------------------------------------------------------------------- */

  return (
    <View className="gap-5 px-gutter py-4">
      <View className="flex-row items-start gap-3">
        <Ionicons name={config.icon} size={ICON_SIZE} color={colors.foreground} />
        <View className="flex-1 gap-0.5">
          <Text variant="body" weight="semibold">
            {productName}
          </Text>
          <Text variant="caption" tone="subtle">
            {config.description}
          </Text>
        </View>
      </View>

      <View className="gap-2">
        <Text variant="label" weight="semibold" tone="muted">
          {needsDestination ? 'FROM' : 'LOCATION'}
        </Text>
        <LocationChips value={location} onChange={setLocation} includeAll={false} />
        {location === null ? null : (
          <Text variant="caption" tone="muted" className="px-gutter">
            Currently {currentHere} at {LOCATION_LABEL[location]}
          </Text>
        )}
      </View>

      {needsDestination ? (
        <View className="gap-2">
          <Text variant="label" weight="semibold" tone="muted">
            TO
          </Text>
          <LocationChips
            value={toLocation}
            onChange={setToLocation}
            includeAll={false}
            // Greyed, not hidden — see LocationChips. Removing the source chip
            // would reflow the row under the user's thumb.
            disabledValues={location === null ? [] : [location]}
          />
          {toLocation === null ? null : (
            <Text variant="caption" tone="muted" className="px-gutter">
              Currently {currentThere} at {LOCATION_LABEL[toLocation]}
            </Text>
          )}
        </View>
      ) : null}

      <TextInput
        label={config.quantityLabel}
        hint={config.quantityHint}
        required
        value={quantityText}
        onChangeText={setQuantityText}
        keyboardType="number-pad"
        inputMode="numeric"
        placeholder="0"
        autoFocus
      />

      <TextInput
        label={config.reasonRequired ? 'Reason' : 'Reason (optional)'}
        required={config.reasonRequired}
        value={reason}
        onChangeText={setReason}
        placeholder={config.reasonRequired ? 'Why the count differs' : 'Add a note'}
        multiline
      />

      {/*
        The confirmation summary, shown BEFORE the button rather than in a modal
        after it. A dialog that appears under a thumb already travelling toward
        "confirm" is not a confirmation.
      */}
      {quantity !== null && location !== null ? (
        <Card padding="md" className="gap-2">
          <Text variant="label" weight="semibold" tone="muted">
            SUMMARY
          </Text>

          <View className="flex-row items-center justify-between">
            <Text variant="bodySm" tone="muted">
              {LOCATION_LABEL[location]}
            </Text>
            <View className="flex-row items-center gap-2">
              <Text variant="body">{currentHere}</Text>
              <Ionicons name="arrow-forward" size={14} color={colors.muted} />
              <Text
                variant="body"
                weight="semibold"
                tone={predicted !== null && predicted < 0 ? 'destructive' : 'default'}
              >
                {predicted}
              </Text>
            </View>
          </View>

          {needsDestination && toLocation !== null ? (
            <View className="flex-row items-center justify-between">
              <Text variant="bodySm" tone="muted">
                {LOCATION_LABEL[toLocation]}
              </Text>
              <View className="flex-row items-center gap-2">
                <Text variant="body">{currentThere}</Text>
                <Ionicons name="arrow-forward" size={14} color={colors.muted} />
                <Text variant="body" weight="semibold">
                  {currentThere + quantity}
                </Text>
              </View>
            </View>
          ) : null}

          {kind === 'adjustment' ? (
            <Text variant="caption" tone="muted">
              {predicted === currentHere
                ? 'No change — the count matches. This is still recorded, as evidence the count happened.'
                : `Difference of ${formatDelta({ type: 'ADJUSTMENT', quantity: (predicted ?? 0) - currentHere })}.`}
            </Text>
          ) : null}

          {/*
            Said out loud, because the alternative is somebody trusting this
            number over the one the server returns a second later.
          */}
          <Text variant="caption" tone="subtle">
            Expected result. The server confirms the final figure.
          </Text>
        </Card>
      ) : null}

      {predicted !== null && predicted < 0 ? (
        <Badge
          label={`Not enough stock — only ${currentHere} at ${location === null ? '' : LOCATION_LABEL[location]}`}
          tone="destructive"
          size="md"
        />
      ) : null}

      {validationError === null ? null : (
        <Text variant="bodySm" tone="destructive">
          {validationError}
        </Text>
      )}

      {/*
        ================== THE STALE-COUNT REVIEW ==================
        A count refused because the shelf moved underneath it is NOT a failure
        to report and dismiss. The number the person physically counted is
        still perfectly good; only the premise it was taken against has
        changed.

        So all three figures are laid out side by side and the person decides.
        There is deliberately NO "apply anyway" button: overwriting a newer
        quantity with a count taken before it is exactly the silent data loss
        the compare-and-set exists to prevent. Reloading re-seeds the form with
        the current figure, and re-submitting is then an honest, informed act.
        ============================================================
      */}
      {countConflict === null ? null : (
        <Card padding="md" className="gap-3">
          <Text variant="body" weight="semibold" tone="destructive">
            Stock changed while you were counting
          </Text>

          {/*
            Each row is ONE accessible element rather than two. A screen reader
            walking "Shown when you started", "12", "Current stock", "8" makes
            the listener hold four fragments and pair them up; "Shown when you
            started: 12" is the sentence a person would actually say.
          */}
          <View className="gap-1.5">
            {(
              [
                ['Shown when you started', countConflict.expected, 'medium'],
                ['Current stock', countConflict.current, 'semibold'],
                ['You counted', countConflict.counted, 'semibold'],
              ] as const
            ).map(([label, value, weight]) => (
              <View
                key={label}
                accessible
                accessibilityLabel={`${label}: ${String(value)}`}
                className="flex-row justify-between"
              >
                <Text variant="bodySm" tone="muted">
                  {label}
                </Text>
                <Text variant="bodySm" weight={weight}>
                  {value}
                </Text>
              </View>
            ))}
          </View>

          <Text variant="caption" tone="muted">
            Nothing was changed. Reload to count against the current figure, or go
            back and check the shelf again.
          </Text>

          <Button
            label="Reload current stock"
            variant="secondary"
            onPress={() => { void onReload(); }}
            accessibilityHint="Fetches the current quantity and clears this count"
          />
        </Card>
      )}

      {mutation.isError && countConflict === null ? (
        isDefinitelyUnapplied(mutation.error) ? (
          <Card padding="md" className="gap-1">
            <Text variant="bodySm" tone="destructive" weight="semibold">
              {getStockErrorMessage(mutation.error)}
            </Text>
            <Text variant="caption" tone="muted">
              Nothing was changed. You can safely try again.
            </Text>
          </Card>
        ) : (
          // NOT "failed". The server may have applied this and only the answer
          // was lost, and guessing is wrong about half the time — which for a
          // stock movement means either a count that does not add up or a
          // customer promised something that is not on the shelf.
          //
          // Retrying IS safe, because the idempotency key is held across
          // attempts — see `useIdempotencyKey`.
          <UnknownResultNotice
            operation={config.action.toLowerCase()}
            advice={unknownResultAdvice(true)}
          />
        )
      ) : null}

      {gate.blockedReason === null ? null : (
        <RefreshNotice message={gate.blockedReason} tone="warning" />
      )}

      <Button
        label={config.action}
        variant={config.tone}
        onPress={submit}
        disabled={!canSubmit}
        loading={mutation.isPending}
        fullWidth
      />

      <Button label="Cancel" variant="ghost" onPress={onDone} fullWidth />
    </View>
  );
}
