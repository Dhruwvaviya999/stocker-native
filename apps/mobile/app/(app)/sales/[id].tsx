import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { ErrorState, LoadingState, useToast } from '@/components/feedback';
import { ConfirmDialog } from '@/components/overlay';
import { Header, Screen } from '@/components/layout';
import { Badge, Button, Card, Divider, Text } from '@/components/ui';
import { formatCount, formatPaise, plural } from '@/lib/format';
import { LOCATION_LABEL } from '@/features/inventory';
import {
  canCancel,
  canConfirm,
  canEdit,
  canFulfil,
  canReturn,
  customerLabel,
  formatDate,
  formatDateTime,
  getSalesErrorMessage,
  SALE_STATUS_ICON,
  SALE_STATUS_LABEL,
  SALE_STATUS_TONE,
  SaleItemsTable,
  useCancelSale,
  useConfirmSale,
  useSale,
  type SaleStockEvent,
} from '@/features/sales';
import { useHasPermission } from '@/store/company-store';

interface FactProps {
  label: string;
  value: string;
}

/** One figure of the summary: a caption over its value, two to a row. */
function Fact({ label, value }: FactProps) {
  return (
    <View className="w-1/2 gap-0.5 pr-3">
      <Text variant="caption" tone="subtle">
        {label}
      </Text>
      <Text variant="bodySm" weight="medium" numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

interface StockEventRowProps {
  event: SaleStockEvent;
  direction: 'out' | 'in';
  /** The whole sale moves, so this is the sale's own count. */
  quantity: number;
}

/**
 * The fulfilment or the return, as recorded: one compact row each.
 *
 * The IDEMPOTENCY KEY is shown, quietly. It is the one thing somebody can read
 * back over a phone when a movement is being queried, and the server publishes
 * it precisely so a client can recognise its own operation.
 */
function StockEventRow({ event, direction, quantity }: StockEventRowProps) {
  const out = direction === 'out';

  return (
    <View className="gap-1 p-4">
      <View className="flex-row items-center justify-between gap-3">
        <Text variant="bodySm" weight="medium" className="flex-1" numberOfLines={1}>
          {out ? 'Fulfilled from' : 'Returned to'} {LOCATION_LABEL[event.location]}
        </Text>
        <Text variant="bodySm" weight="semibold" tone={out ? 'destructive' : 'success'}>
          {out ? '−' : '+'}
          {formatCount(quantity)}
        </Text>
      </View>
      {/* Server timestamps, never the device's clock. */}
      <Text variant="caption" tone="subtle">
        {formatDateTime(event.at)} · by {event.by?.name ?? 'Unknown user'}
      </Text>
      {event.notes === undefined ? null : (
        <Text variant="caption" tone="muted" className="italic">
          {event.notes}
        </Text>
      )}
      <Text variant="caption" tone="subtle" selectable>
        Ref {event.idempotencyKey}
      </Text>
    </View>
  );
}

/**
 * One sale: what was sold, what has happened to it, and what can be done next.
 *
 * ACTIONS ARE CONTEXTUAL. Only the operations the current status actually
 * permits are shown — an action that always fails is its own kind of broken —
 * and the permission checks narrow it further. The server re-checks both.
 */
export default function SaleDetailScreen() {
  const router = useRouter();
  const toast = useToast();
  const params = useLocalSearchParams<{ id: string }>();
  const saleId = params.id;

  const saleQuery = useSale(saleId);
  const confirm = useConfirmSale();
  const cancel = useCancelSale();
  const [confirmingCancel, setConfirmingCancel] = useState(false);

  // Permissions gate what is OFFERED. The server checks again on every request.
  const canUpdatePermission = useHasPermission('sale:update');
  const canConfirmPermission = useHasPermission('sale:confirm');
  const canCancelPermission = useHasPermission('sale:cancel');
  const canFulfilPermission = useHasPermission('sale:fulfill');
  const canReturnPermission = useHasPermission('sale:return');

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/sales');
  };

  if (saleQuery.isPending) {
    return (
      <Screen>
        <Header title="Sale" onBack={goBack} />
        <LoadingState label="Loading sale" />
      </Screen>
    );
  }

  if (saleQuery.isError) {
    return (
      <Screen>
        <Header title="Sale" onBack={goBack} />
        <ErrorState
          description={getSalesErrorMessage(saleQuery.error)}
          onRetry={() => {
            void saleQuery.refetch();
          }}
        />
      </Screen>
    );
  }

  const sale = saleQuery.data;

  const showEdit = canEdit(sale.status) && canUpdatePermission;
  const showConfirm = canConfirm(sale.status) && canConfirmPermission;
  const showCancel = canCancel(sale.status) && canCancelPermission;
  const showFulfil = canFulfil(sale.status) && canFulfilPermission;
  const showReturn = canReturn(sale.status) && canReturnPermission;

  const actionError = confirm.errorMessage ?? cancel.errorMessage;
  const busy = confirm.isPending || cancel.isPending;
  const phone = sale.customer?.phone;

  return (
    <Screen scroll>
      <Header
        title={sale.salesOrderNumber}
        subtitle={customerLabel(sale.customer)}
        onBack={goBack}
      />

      <View className="gap-4 py-4">
        {/* Everything about the sale at a glance, in one card. */}
        <Card padding="md" className="gap-4">
          <View className="flex-row items-start justify-between gap-3">
            <Badge
              label={SALE_STATUS_LABEL[sale.status]}
              tone={SALE_STATUS_TONE[sale.status]}
              icon={SALE_STATUS_ICON[sale.status]}
              size="md"
            />
            <View className="items-end">
              <Text variant="title" weight="semibold">
                {formatPaise(sale.subtotalPaise)}
              </Text>
              <Text variant="caption" tone="subtle">
                {sale.itemCount} {plural(sale.itemCount, 'item')} ·{' '}
                {formatCount(sale.totalQuantity)} pcs
              </Text>
            </View>
          </View>

          <Divider />

          <View className="flex-row flex-wrap gap-y-3">
            <Fact label="Sale date" value={formatDate(sale.orderDate)} />
            {phone === undefined ? null : <Fact label="Phone" value={phone} />}
            {sale.confirmedAt === undefined ? null : (
              <Fact label="Confirmed" value={formatDateTime(sale.confirmedAt)} />
            )}
            {sale.cancelledAt === undefined ? null : (
              <Fact label="Cancelled" value={formatDateTime(sale.cancelledAt)} />
            )}
          </View>
        </Card>

        {sale.notes === undefined ? null : (
          <Card padding="md">
            <Text variant="bodySm" tone="muted">
              {sale.notes}
            </Text>
          </Card>
        )}

        {/* --------------------------------------------------------------- */}
        {/* Items                                                            */}
        {/* --------------------------------------------------------------- */}

        <View className="gap-2">
          <Text variant="label" weight="semibold" tone="muted">
            ITEMS ({sale.itemCount})
          </Text>

          <SaleItemsTable items={sale.items} />
        </View>

        {/* --------------------------------------------------------------- */}
        {/* Stock movements                                                  */}
        {/* --------------------------------------------------------------- */}

        {sale.fulfillment === undefined && sale.returnRecord === undefined ? null : (
          <View className="gap-2">
            <Text variant="label" weight="semibold" tone="muted">
              STOCK MOVEMENTS
            </Text>

            <Card padding="none">
              {sale.fulfillment === undefined ? null : (
                <StockEventRow
                  event={sale.fulfillment}
                  direction="out"
                  quantity={sale.totalQuantity}
                />
              )}
              {sale.fulfillment === undefined || sale.returnRecord === undefined ? null : (
                <Divider />
              )}
              {sale.returnRecord === undefined ? null : (
                <StockEventRow
                  event={sale.returnRecord}
                  direction="in"
                  quantity={sale.totalQuantity}
                />
              )}
            </Card>
          </View>
        )}

        {/* --------------------------------------------------------------- */}
        {/* Actions                                                          */}
        {/* --------------------------------------------------------------- */}

        {actionError === null ? null : (
          <Card padding="md">
            <Text variant="bodySm" tone="destructive">
              {actionError}
            </Text>
          </Card>
        )}

        <View className="gap-2">
          {showFulfil ? (
            <Button
              label="Fulfil sale"
              leftIcon="bag-check-outline"
              onPress={() => router.push({ pathname: '/sales/fulfil', params: { id: sale.id } })}
              fullWidth
            />
          ) : null}

          {showConfirm ? (
            <Button
              label="Confirm sale"
              leftIcon="checkmark-circle-outline"
              onPress={() =>
                confirm.mutate(sale.id, {
                  onSuccess: () => { toast.success('Sale confirmed', sale.salesOrderNumber); },
                })
              }
              loading={confirm.isPending}
              disabled={busy}
              fullWidth
            />
          ) : null}

          {showEdit ? (
            <Button
              label="Edit sale"
              variant="outline"
              onPress={() => router.push({ pathname: '/sales/edit', params: { id: sale.id } })}
              disabled={busy}
              fullWidth
            />
          ) : null}

          {showReturn ? (
            <Button
              label="Return sale"
              variant="outline"
              leftIcon="return-down-back-outline"
              onPress={() => router.push({ pathname: '/sales/return', params: { id: sale.id } })}
              fullWidth
            />
          ) : null}

          {showCancel ? (
            <Button
              label="Cancel sale"
              variant="destructive"
              onPress={() => { setConfirmingCancel(true); }}
              loading={cancel.isPending}
              disabled={busy}
              fullWidth
            />
          ) : null}
        </View>
      </View>

      {/*
        Cancelling voids something the business told a customer. The description
        says what it does AND what it does not — people reach for "cancel" when
        they mean "return", and the difference is whether goods have moved.
      */}
      <ConfirmDialog
        visible={confirmingCancel}
        title="Cancel this sale?"
        description={`${sale.salesOrderNumber} will be marked cancelled. Nothing has been fulfilled, so no stock moves — but the sale can no longer be confirmed or fulfilled.`}
        confirmLabel="Cancel sale"
        cancelLabel="Keep the sale"
        loading={cancel.isPending}
        onCancel={() => { setConfirmingCancel(false); }}
        onConfirm={() => {
          cancel.mutate(sale.id, {
            onSuccess: () => { toast.success('Sale cancelled', sale.salesOrderNumber); },
            onSettled: () => { setConfirmingCancel(false); },
          });
        }}
      />
    </Screen>
  );
}
