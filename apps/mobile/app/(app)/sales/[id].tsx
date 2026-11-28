import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { ErrorState, LoadingState, useToast } from '@/components/feedback';
import { ConfirmDialog } from '@/components/overlay';
import { Header, Screen } from '@/components/layout';
import { Badge, Button, Card, Divider, Text } from '@/components/ui';
import { formatPaise } from '@/lib/format';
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
  useCancelSale,
  useConfirmSale,
  useSale,
  variantLabel,
  variantSubLabel,
  type SaleStockEvent,
} from '@/features/sales';
import { useHasPermission } from '@/store/company-store';

interface FactProps {
  label: string;
  value: string;
}

function Fact({ label, value }: FactProps) {
  return (
    <View className="flex-row items-center justify-between gap-3">
      <Text variant="bodySm" tone="muted">
        {label}
      </Text>
      <Text variant="bodySm" weight="medium" numberOfLines={1} className="flex-1 text-right">
        {value}
      </Text>
    </View>
  );
}

interface StockEventCardProps {
  title: string;
  event: SaleStockEvent;
  direction: 'out' | 'in';
}

/**
 * The fulfilment or the return, as recorded.
 *
 * The IDEMPOTENCY KEY is shown, quietly. It is the one thing somebody can read
 * back over a phone when a movement is being queried, and the server publishes
 * it precisely so a client can recognise its own operation.
 */
function StockEventCard({ title, event, direction }: StockEventCardProps) {
  return (
    <View className="gap-2">
      <Text variant="label" weight="semibold" tone="muted">
        {title}
      </Text>
      <Card padding="md" className="gap-3">
        {/* Server timestamps, never the device's clock. */}
        <Fact label="When" value={formatDateTime(event.at)} />
        <Divider />
        <Fact
          label={direction === 'out' ? 'Taken from' : 'Returned to'}
          value={LOCATION_LABEL[event.location]}
        />
        <Divider />
        <Fact label="By" value={event.by?.name ?? 'Unknown user'} />
        {event.notes === undefined ? null : (
          <>
            <Divider />
            <Text variant="bodySm" tone="muted" className="italic">
              {event.notes}
            </Text>
          </>
        )}
        <Divider />
        <View className="gap-0.5">
          <Text variant="caption" tone="subtle">
            Reference
          </Text>
          <Text variant="caption" tone="muted" selectable>
            {event.idempotencyKey}
          </Text>
        </View>
      </Card>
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

  return (
    <Screen scroll>
      <Header
        title={sale.salesOrderNumber}
        subtitle={customerLabel(sale.customer)}
        onBack={goBack}
      />

      <View className="gap-4 py-4">
        <View className="flex-row items-center justify-between">
          <Badge
            label={SALE_STATUS_LABEL[sale.status]}
            tone={SALE_STATUS_TONE[sale.status]}
            icon={SALE_STATUS_ICON[sale.status]}
            size="md"
          />
          <Text variant="title" weight="semibold">
            {formatPaise(sale.subtotalPaise)}
          </Text>
        </View>

        <Card padding="md" className="gap-3">
          <Fact label="Sale date" value={formatDate(sale.orderDate)} />
          {sale.customer === null ? null : (
            <>
              <Divider />
              <Fact label="Customer" value={sale.customer.name} />
              {sale.customer.phone === undefined ? null : (
                <>
                  <Divider />
                  <Fact label="Phone" value={sale.customer.phone} />
                </>
              )}
            </>
          )}
          {sale.confirmedAt === undefined ? null : (
            <>
              <Divider />
              <Fact label="Confirmed" value={formatDateTime(sale.confirmedAt)} />
            </>
          )}
          {sale.cancelledAt === undefined ? null : (
            <>
              <Divider />
              <Fact label="Cancelled" value={formatDateTime(sale.cancelledAt)} />
            </>
          )}
          <Divider />
          <Fact label="Units" value={String(sale.totalQuantity)} />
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

          <Card padding="none">
            {sale.items.map((item, index) => (
              <View key={item.id}>
                {index === 0 ? null : <Divider />}
                <View className="gap-2 p-4">
                  <View className="gap-0.5">
                    <Text variant="bodySm" weight="medium" numberOfLines={2}>
                      {variantLabel(item.variant)}
                    </Text>
                    {variantSubLabel(item.variant) === '' ? null : (
                      <Text variant="caption" tone="subtle" numberOfLines={1}>
                        {variantSubLabel(item.variant)}
                      </Text>
                    )}
                  </View>

                  <View className="flex-row items-end justify-between gap-3">
                    <Text variant="bodySm" weight="medium">
                      {item.quantity} × {formatPaise(item.unitSellingPricePaise)}
                    </Text>
                    <Text variant="bodySm" weight="semibold">
                      {formatPaise(item.lineTotalPaise)}
                    </Text>
                  </View>
                </View>
              </View>
            ))}

            <Divider />
            <View className="flex-row items-center justify-between p-4">
              <Text variant="bodySm" weight="semibold">
                Subtotal
              </Text>
              <Text variant="body" weight="semibold">
                {formatPaise(sale.subtotalPaise)}
              </Text>
            </View>
          </Card>
        </View>

        {/* --------------------------------------------------------------- */}
        {/* Stock events                                                     */}
        {/* --------------------------------------------------------------- */}

        {sale.fulfillment === undefined ? null : (
          <StockEventCard title="FULFILMENT" event={sale.fulfillment} direction="out" />
        )}

        {sale.returnRecord === undefined ? null : (
          <StockEventCard title="RETURN" event={sale.returnRecord} direction="in" />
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

        {/*
          Each of these explains an ABSENCE. A screen that simply omits the
          button leaves somebody hunting for it; saying why is cheaper than the
          support call.
        */}
        {sale.status === 'CONFIRMED' ? (
          <Text variant="caption" tone="subtle" className="text-center">
            Confirming committed to this sale. No stock has moved yet — that happens when it is
            fulfilled.
          </Text>
        ) : null}

        {sale.status === 'FULFILLED' ? (
          <Text variant="caption" tone="subtle" className="text-center">
            The goods have left. A fulfilled sale cannot be cancelled — taking the goods back is a
            return, which is recorded in its own right.
          </Text>
        ) : null}

        {sale.status === 'RETURNED' ? (
          <Text variant="caption" tone="subtle" className="text-center">
            The stock is back. Further corrections are made through an inventory adjustment, which
            is itself recorded.
          </Text>
        ) : null}

        {sale.status === 'CANCELLED' ? (
          <Text variant="caption" tone="subtle" className="text-center">
            This sale was cancelled before any goods left. Nothing was moved.
          </Text>
        ) : null}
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
