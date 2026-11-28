import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { EmptyState, ErrorState, ListSkeleton, LoadingState, useToast } from '@/components/feedback';
import { ConfirmDialog } from '@/components/overlay';
import { Header, Screen } from '@/components/layout';
import { Badge, Button, Card, Divider, Text } from '@/components/ui';
import { formatPaise, formatProgress } from '@/lib/format';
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
  PURCHASE_STATUS_ICON,
  PURCHASE_STATUS_LABEL,
  PURCHASE_STATUS_TONE,
  useCancelPurchaseOrder,
  usePurchaseOrder,
  usePurchaseReturns,
  useReceipts,
  useSubmitPurchaseOrder,
  variantLabel,
  variantSubLabel,
} from '@/features/purchasing';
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

  return (
    <Screen scroll>
      <Header
        title={order.purchaseOrderNumber}
        subtitle={order.supplier?.name ?? 'Unknown supplier'}
        onBack={goBack}
      />

      <View className="gap-4 py-4">
        <View className="flex-row items-center justify-between">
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

        <Card padding="md" className="gap-3">
          <Fact label="Order date" value={formatDate(order.orderDate)} />
          {order.expectedDate === undefined ? null : (
            <>
              <Divider />
              <Fact label="Expected" value={formatDate(order.expectedDate)} />
            </>
          )}
          {order.supplierReference === undefined ? null : (
            <>
              <Divider />
              <Fact label="Supplier reference" value={order.supplierReference} />
            </>
          )}
          <Divider />
          <Fact
            label="Received"
            value={formatProgress(order.totalReceivedQuantity, order.totalOrderedQuantity)}
          />
          {order.totalReturnedQuantity === 0 ? null : (
            <>
              <Divider />
              <Fact label="Returned to supplier" value={String(order.totalReturnedQuantity)} />
            </>
          )}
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
          <Text variant="label" weight="semibold" tone="muted">
            ITEMS ({order.itemCount})
          </Text>

          <Card padding="none">
            {order.items.map((item, index) => (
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
                    <View className="flex-row gap-4">
                      <View>
                        <Text variant="caption" tone="subtle">
                          Ordered
                        </Text>
                        <Text variant="bodySm" weight="medium">
                          {item.orderedQuantity}
                        </Text>
                      </View>
                      <View>
                        <Text variant="caption" tone="subtle">
                          Received
                        </Text>
                        <Text
                          variant="bodySm"
                          weight="medium"
                          tone={item.receivedQuantity > 0 ? 'success' : 'default'}
                        >
                          {item.receivedQuantity}
                        </Text>
                      </View>
                      <View>
                        <Text variant="caption" tone="subtle">
                          Remaining
                        </Text>
                        <Text
                          variant="bodySm"
                          weight="medium"
                          tone={item.remainingQuantity > 0 ? 'warning' : 'muted'}
                        >
                          {item.remainingQuantity}
                        </Text>
                      </View>
                      {item.returnedQuantity === 0 ? null : (
                        <View>
                          <Text variant="caption" tone="subtle">
                            Returned
                          </Text>
                          <Text variant="bodySm" weight="medium" tone="destructive">
                            {item.returnedQuantity}
                          </Text>
                        </View>
                      )}
                    </View>

                    <View className="items-end">
                      <Text variant="caption" tone="subtle">
                        {formatPaise(item.unitPurchasePricePaise)} each
                      </Text>
                      <Text variant="bodySm" weight="semibold">
                        {formatPaise(item.lineTotalPaise)}
                      </Text>
                    </View>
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
                {formatPaise(order.subtotalPaise)}
              </Text>
            </View>
          </Card>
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
                  description="Each delivery against this order will appear here."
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
                    toast.success('Order sent to supplier', order.purchaseOrderNumber);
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

        {order.status === 'RECEIVED' ? (
          <Text variant="caption" tone="subtle" className="text-center">
            This order is complete. Faulty or excess goods can be returned to the supplier; other
            corrections are made through an inventory adjustment, which is itself recorded.
          </Text>
        ) : null}

        {order.status === 'PARTIAL' && !showCancel ? (
          <Text variant="caption" tone="subtle" className="text-center">
            A partly delivered order cannot be cancelled — some of these goods are already in stock.
          </Text>
        ) : null}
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
