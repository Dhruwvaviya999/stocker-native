import { useState } from 'react';
import { View } from 'react-native';

import { useToast } from '@/components/feedback';
import { TextInput } from '@/components/form';
import { Button, Card, Text, ToggleRow } from '@/components/ui';
import { useHasPermission } from '@/store/company-store';

import { StockStateBadge } from './stock-state-badge';
import type { Inventory } from './types';
import { useUpdateReorderSettings } from './use-inventory';

/**
 * The same ceiling the server enforces. Kept as a constant here so the message
 * can name the number rather than saying "too large".
 */
const MAX_REORDER_VALUE = 10_000_000;

/**
 * Parses one field of the form.
 *
 * ============ EMPTY MEANS "CLEAR IT", NOT "LEAVE IT" ============
 * The server distinguishes an omitted field (keep the stored value) from an
 * explicit null (clear it). A form does not have "omitted" — every field is
 * either filled in or blank — so blank has to mean one of the two, and it means
 * CLEAR. That is what a person emptying a box expects, and the alternative
 * would make a threshold impossible to remove through the UI.
 * ================================================================
 */
export function parseReorderField(
  raw: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, value: null };

  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: 'Whole units only — no decimals or signs.' };
  }

  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) {
    return { ok: false, error: 'That is not a number this app can use.' };
  }
  if (value > MAX_REORDER_VALUE) {
    return { ok: false, error: `Keep it at or below ${MAX_REORDER_VALUE.toLocaleString()}.` };
  }

  return { ok: true, value };
}

/**
 * Checks the pair the way the server will.
 *
 * Done here as well as there, and the duplication is deliberate: a person who
 * has just typed two numbers should be told immediately, not after a round
 * trip. The server's check is the one that counts — this one only saves a
 * request.
 */
export function validateReorderPair(
  point: number | null,
  target: number | null,
): string | null {
  if (point === null || target === null) return null;
  if (target < point) {
    return '"Reorder up to" must be at least the min stock — restocking to below it would raise the alert again straight away.';
  }
  return null;
}

export interface ReorderSettingsCardProps {
  position: Inventory;
}

/**
 * Reorder policy for one position: the point, the target, and a mute switch.
 *
 * ============ WHAT THIS SCREEN DOES NOT DO ============
 * It does not order anything. `suggestedReplenishment` is displayed as a
 * suggestion and there is no button beside it — nothing in this application
 * creates a purchase order from a stock level, by design. Somebody raises one,
 * having looked at the number.
 * =====================================================
 *
 * The permission is checked to decide what is OFFERED. The server checks again
 * on the request, so a read-only card is a courtesy, never the protection.
 */
export function ReorderSettingsCard({ position }: ReorderSettingsCardProps) {
  const canEdit = useHasPermission('inventory:reorder_settings');
  const update = useUpdateReorderSettings(position.id);
  const toast = useToast();

  const [editing, setEditing] = useState(false);
  const [point, setPoint] = useState(
    position.reorderPoint === null ? '' : String(position.reorderPoint),
  );
  const [target, setTarget] = useState(
    position.reorderTarget === null ? '' : String(position.reorderTarget),
  );
  const [localError, setLocalError] = useState<string | null>(null);

  function beginEditing(): void {
    // Re-seeded from the position on every open, so a cancelled edit followed
    // by a stock movement never re-submits the figures that were on screen
    // before the movement.
    setPoint(position.reorderPoint === null ? '' : String(position.reorderPoint));
    setTarget(position.reorderTarget === null ? '' : String(position.reorderTarget));
    setLocalError(null);
    setEditing(true);
  }

  function save(): void {
    const parsedPoint = parseReorderField(point);
    if (!parsedPoint.ok) {
      setLocalError(parsedPoint.error);
      return;
    }

    const parsedTarget = parseReorderField(target);
    if (!parsedTarget.ok) {
      setLocalError(parsedTarget.error);
      return;
    }

    const pairError = validateReorderPair(parsedPoint.value, parsedTarget.value);
    if (pairError !== null) {
      setLocalError(pairError);
      return;
    }

    setLocalError(null);
    update.mutate(
      { reorderPoint: parsedPoint.value, reorderTarget: parsedTarget.value },
      {
        onSuccess: () => {
          setEditing(false);
          toast.success('Min stock saved');
        },
      },
    );
  }

  const suggestion = position.suggestedReplenishment;

  return (
    <Card padding="md" className="gap-3">
      <View className="flex-row items-center justify-between gap-2">
        <Text variant="label" weight="semibold" tone="muted">
          REORDER
        </Text>
        <StockStateBadge
          state={position.stockState}
          showNormal
          muted={!position.isReorderEnabled}
        />
      </View>

      {editing ? (
        <View className="gap-3">
          <TextInput
            label="Min stock"
            hint="Alert when stock at this location falls to this level. Leave blank for no alert."
            value={point}
            onChangeText={setPoint}
            keyboardType="number-pad"
            inputMode="numeric"
            placeholder="None"
          />
          <TextInput
            label="Reorder up to"
            hint="What a restock should bring it up to. Used only to suggest a quantity."
            value={target}
            onChangeText={setTarget}
            keyboardType="number-pad"
            inputMode="numeric"
            placeholder="None"
          />

          {localError === null ? null : (
            <Text variant="caption" tone="destructive">
              {localError}
            </Text>
          )}
          {update.errorMessage === null ? null : (
            <Text variant="caption" tone="destructive">
              {update.errorMessage}
            </Text>
          )}

          <View className="flex-row gap-2">
            <Button
              label="Save"
              onPress={save}
              loading={update.isPending}
              className="flex-1"
            />
            <Button
              label="Cancel"
              variant="secondary"
              onPress={() => { setEditing(false); }}
              disabled={update.isPending}
              className="flex-1"
            />
          </View>
        </View>
      ) : (
        <View className="gap-2">
          <View className="flex-row justify-between">
            <Text variant="bodySm" tone="muted">
              Min stock
            </Text>
            <Text variant="bodySm" weight="medium">
              {position.reorderPoint === null ? 'Not set' : String(position.reorderPoint)}
            </Text>
          </View>
          <View className="flex-row justify-between">
            <Text variant="bodySm" tone="muted">
              Reorder up to
            </Text>
            <Text variant="bodySm" weight="medium">
              {position.reorderTarget === null ? 'Not set' : String(position.reorderTarget)}
            </Text>
          </View>

          {/*
            The suggestion, with no action beside it. See the note above the
            component: nothing here orders anything.
          */}
          {suggestion === null || suggestion === 0 ? null : (
            <View className="flex-row justify-between">
              <Text variant="bodySm" tone="muted">
                Suggested order
              </Text>
              <Text variant="bodySm" weight="semibold">
                {suggestion} units
              </Text>
            </View>
          )}

          {position.reorderPoint === null ? (
            <Text variant="caption" tone="subtle">
              No min stock is set, so this location is only reported when it runs out
              completely.
            </Text>
          ) : null}

          {canEdit ? (
            <>
              <ToggleRow
                label="Alerts for this item"
                description="Off keeps the thresholds and stops the notifications."
                value={position.isReorderEnabled}
                disabled={update.isPending}
                onValueChange={(next) => { update.mutate({ isReorderEnabled: next }); }}
              />
              <Button label="Edit thresholds" variant="secondary" onPress={beginEditing} />
            </>
          ) : null}
        </View>
      )}
    </Card>
  );
}
