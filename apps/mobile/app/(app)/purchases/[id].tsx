import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { EmptyState, ErrorState, ListSkeleton, LoadingState, useToast } from '@/components/feedback';
import { ConfirmDialog } from '@/components/overlay';
import { Header, Screen } from '@/components/layout';
import { Badge, Button, Card, Divider, SegmentedButtons, Text } from '@/components/ui';
import { formatCount, formatPaise, formatProgress, plural } from '@/lib/format';
import { LOCATION_LABEL } from '@/features/inventory';
import {
  canCancel,
  canEdit,
  canReceive,
  canReturnToSupplier,
  canSubmit,
  formatDate,
  formatDateTime,
  getPurchasingErrorMessage,
  OrderItemsTable,
  PURCHASE_STATUS_ICON,
  PURCHASE_STATUS_LABEL,
  PURCHASE_STATUS_TONE,
  ReceivingProgress,
  useCancelPurchaseOrder,
  usePurchaseOrder,
  usePurchaseReturns,
  useReceipts,
  useSubmitPurchaseOrder,
  type PurchaseOrderStatus,
} from '@/features/purchasing';
import { useHasPermission } from '@/store/company-store';

type ItemsView = 'all' | 'pending';

/**
 * Statuses with goods in play. A draft has not been placed and a cancelled
 * order never will be (one can only be cancelled before anything arrives), so
 * "received" and "pending" mean nothing there.
 */
const RECEIVING_STATUSES: readonly PurchaseOrderStatus[] = ['PENDING', 'PARTIAL', 'RECEIVED'];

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

/**
 * One purchase order: what was ordered, what has arrived, and what can be done.
 *
 * ACTIONS ARE CONTEXTUAL. Only the operations the current status actually
 * permits are shown — section 40. An action that always fails is its own kind of
 * broken, and the permission checks narrow it further. The server re-checks both.
 */
export default function PurchaseOrderDetailScreen() {
  const router = useRouter();
  const toast = useToast();
  const params = useLocalSearchParams<{ id: string }>();
  const orderId = params.id;

  const orderQuery = usePurchaseOrder(orderId);
  const receiptsQuery = useReceipts(orderId);
  const submit = useSubmitPurchaseOrder();
  const cancel = useCancelPurchaseOrder();
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [itemsView, setItemsView] = useState<ItemsView>('all');

  // Permissions gate what is OFFERED. The server checks again on every request.
  const canUpdatePermission = useHasPermission('purchase:update');
  const canSubmitPermission = useHasPermission('purchase:submit');
  const canCancelPermission = useHasPermission('purchase:cancel');
  const canReceivePermission = useHasPermission('purchase:receive');
  const canReturnPermission = useHasPermission('purchase:return');
  const canViewHistory = useHasPermission('purchase:history');
  // Gated like the receipts history: GET /returns requires purchase:history.
  const returnsQuery = usePurchaseReturns(orderId, canViewHistory);

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/purchases');
  };

  if (orderQuery.isPending) {
    return (
      <Screen>
        <Header title="Purchase order" onBack={goBack} />
        <LoadingState label="Loading purchase order" />
      </Screen>
    );
  }

  if (orderQuery.isError) {
    return (
      <Screen>
        <Header title="Purchase order" onBack={goBack} />
        <ErrorState
          description={getPurchasingErrorMessage(orderQuery.error)}
          onRetry={() => {
            void orderQuery.refetch();
          }}
        />
      </Screen>
    );
  }

  const order = orderQuery.data;
  const receipts = receiptsQuery.data?.items ?? [];
  const purchaseReturns = returnsQuery.data?.items ?? [];

  const showEdit = canEdit(order.status) && canUpdatePermission;
  const showSubmit = canSubmit(order.status) && canSubmitPermission;
  const showCancel = canCancel(order.status) && canCancelPermission;
  const showReceive = canReceive(order.status) && canReceivePermission;
  const showReturn = canReturnToSupplier(order) && canReturnPermission;

  const actionError = submit.errorMessage ?? cancel.errorMessage;
  const busy = submit.isPending || cancel.isPending;

  const receiving = RECEIVING_STATUSES.includes(order.status);
  // Worth a switch only when some sizes are in and some are not.
  const canFilterPending = order.status === 'PARTIAL';
  const pendingLines = order.items.filter((item) => item.remainingQuantity > 0).length;

  return (
    <Screen scroll>
      <Header
        title={order.purchaseOrderNumber}
        subtitle={order.supplier?.name ?? 'Unknown supplier'}
        onBack={goBack}
      />

      <View className="gap-4 py-4">
        {/* Everything about the order at a glance, in one card. */}
        <Card padding="md" className="gap-4">
          <View className="flex-row items-center justify-between gap-3">
            <Badge
              label={PURCHASE_STATUS_LABEL[order.status]}
              tone={PURCHASE_STATUS_TONE[order.status]}
              icon={PURCHASE_STATUS_ICON[order.status]}
              size="md"
            />
            <Text variant="title" weight="semibold">
              {formatPaise(order.subtotalPaise)}
            </Text>
          </View>

          {receiving ? (
            <View className="gap-2">
              <View className="flex-row items-center justify-between gap-3">
                <Text variant="bodySm" tone="muted">
                  Received
                </Text>
                <Text variant="bodySm" weight="medium">
                  {formatProgress(order.totalReceivedQuantity, order.totalOrderedQuantity)}
                </Text>
              </View>
              <ReceivingProgress
                received={order.totalReceivedQuantity}
                ordered={order.totalOrderedQuantity}
              />
            </View>
          ) : null}

          <Divider />

          <View className="flex-row flex-wrap gap-y-3">
            <Fact label="Order date" value={formatDate(order.orderDate)} />
            {order.expectedDate === undefined ? null : (
              <Fact label="Expected" value={formatDate(order.expectedDate)} />
            )}
            {order.supplierReference === undefined ? null : (
              <Fact label="Supplier reference" value={order.supplierReference} />
            )}
            {order.totalReturnedQuantity === 0 ? null : (
              <Fact
                label="Returned to supplier"
                value={`${formatCount(order.totalReturnedQuantity)} ${plural(order.totalReturnedQuantity, 'unit')}`}
              />
            )}
          </View>
        </Card>

        {order.notes === undefined ? null : (
          <Card padding="md">
            <Text variant="bodySm" tone="muted">
              {order.notes}
            </Text>
          </Card>
        )}

        {/* --------------------------------------------------------------- */}
        {/* Items                                                            */}
        {/* --------------------------------------------------------------- */}

        <View className="gap-2">
          <View className="flex-row items-center justify-between gap-3">
            <Text variant="label" weight="semibold" tone="muted">
              ITEMS ({order.itemCount})
            </Text>
            {canFilterPending ? (
              <SegmentedButtons
                options={[
                  { value: 'all', label: 'All' },
                  {
                    value: 'pending',
                    label: `Pending ${String(pendingLines)}`,
                    accessibilityLabel: `Pending, ${String(pendingLines)} ${plural(pendingLines, 'item')}`,
                  },
                ]}
                value={itemsView}
                onChange={setItemsView}
                width="hug"
                size="sm"
              />
            ) : null}
          </View>

          <OrderItemsTable
            items={order.items}
            mode={receiving ? 'receiving' : 'quantity'}
            pendingOnly={canFilterPending && itemsView === 'pending'}
          />
        </View>

        {/* --------------------------------------------------------------- */}
        {/* Receiving history                                                */}
        {/* --------------------------------------------------------------- */}

        {canViewHistory ? (
          <View className="gap-2">
            <Text variant="label" weight="semibold" tone="muted">
              RECEIVING HISTORY
            </Text>

            <Card padding="none">
              {receiptsQuery.isPending ? <ListSkeleton label="Loading history" variant="row" rows={3} /> : null}

              {receiptsQuery.isSuccess && receipts.length === 0 ? (
                <EmptyState
                  icon="time-outline"
                  title="Nothing received yet"
                />
              ) : null}

              {receipts.map((receipt, index) => (
                <View key={receipt.id}>
                  {index === 0 ? null : <Divider />}
                  <View className="gap-1 p-4">
                    <View className="flex-row items-center justify-between gap-3">
                      {/* Server timestamps, never the device's clock. */}
                      <Text variant="bodySm" weight="medium">
                        {formatDateTime(receipt.receivedAt)}
                      </Text>
                      <Text variant="bodySm" weight="semibold" tone="success">
                        +{receipt.totalQuantity}
                      </Text>
                    </View>
                    <Text variant="caption" tone="subtle">
                      {LOCATION_LABEL[receipt.location]} · by{' '}
                      {receipt.receivedBy?.name ?? 'Unknown user'}
                    </Text>
                    {receipt.notes === undefined ? null : (
                      <Text variant="caption" tone="muted" className="italic">
                        {receipt.notes}
                      </Text>
                    )}
                  </View>
                </View>
              ))}
            </Card>
          </View>
        ) : null}

        {/* --------------------------------------------------------------- */}
        {/* Returns to supplier                                              */}
        {/* --------------------------------------------------------------- */}

        {canViewHistory && purchaseReturns.length > 0 ? (
          <View className="gap-2">
            <Text variant="label" weight="semibold" tone="muted">
              RETURNS TO SUPPLIER
            </Text>

            <Card padding="none">
              {purchaseReturns.map((purchaseReturn, index) => (
                <View key={purchaseReturn.id}>
                  {index === 0 ? null : <Divider />}
                  <View className="gap-1 p-4">
                    <View className="flex-row items-center justify-between gap-3">
                      <Text variant="bodySm" weight="medium">
                        {formatDateTime(purchaseReturn.returnedAt)}
                      </Text>
                      <Text variant="bodySm" weight="semibold" tone="destructive">
                        −{purchaseReturn.totalQuantity}
                      </Text>
                    </View>
                    <Text variant="caption" tone="subtle">
                      {LOCATION_LABEL[purchaseReturn.location]} · by{' '}
                      {purchaseReturn.returnedBy?.name ?? 'Unknown user'}
                    </Text>
                    {purchaseReturn.reason === undefined ? null : (
                      <Text variant="caption" tone="muted" className="italic">
                        {purchaseReturn.reason}
                      </Text>
                    )}
                  </View>
                </View>
              ))}
            </Card>
          </View>
        ) : null}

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
          {showReceive ? (
            <Button
              label="Receive goods"
              leftIcon="download-outline"
              onPress={() =>
                router.push({ pathname: '/purchases/receive', params: { id: order.id } })
              }
              fullWidth
            />
          ) : null}

          {showReturn ? (
            <Button
              label="Return to supplier"
              variant="outline"
              leftIcon="return-up-forward-outline"
              onPress={() =>
                router.push({ pathname: '/purchases/return', params: { id: order.id } })
              }
              disabled={busy}
              fullWidth
            />
          ) : null}

          {showEdit ? (
            <Button
              label="Edit order"
              variant="outline"
              onPress={() =>
                router.push({ pathname: '/purchases/edit', params: { id: order.id } })
              }
              disabled={busy}
              fullWidth
            />
          ) : null}

          {showSubmit ? (
            <Button
              label="Submit to supplier"
              leftIcon="paper-plane-outline"
              onPress={() =>
                submit.mutate(order.id, {
                  onSuccess: () => {
                    toast.success('Order submitted', order.purchaseOrderNumber);
                  },
                })
              }
              loading={submit.isPending}
              disabled={busy}
              fullWidth
            />
          ) : null}

          {showCancel ? (
            <Button
              label="Cancel order"
              variant="destructive"
              onPress={() => { setConfirmingCancel(true); }}
              loading={cancel.isPending}
              disabled={busy}
              fullWidth
            />
          ) : null}
        </View>
      </View>

      <ConfirmDialog
        visible={confirmingCancel}
        title="Cancel this order?"
        description={`${order.purchaseOrderNumber} will be marked cancelled. Nothing has been received against it, so no stock changes — but it can no longer be received.`}
        confirmLabel="Cancel order"
        cancelLabel="Keep the order"
        loading={cancel.isPending}
        onCancel={() => { setConfirmingCancel(false); }}
        onConfirm={() => {
          cancel.mutate(order.id, {
            onSuccess: () => { toast.success('Order cancelled', order.purchaseOrderNumber); },
            onSettled: () => { setConfirmingCancel(false); },
          });
        }}
      />
    </Screen>
  );
}
