import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';

import { EmptyState, ErrorState, ListSkeleton, LoadingState, useToast } from '@/components/feedback';
import { ConfirmDialog } from '@/components/overlay';
import { Header, Screen } from '@/components/layout';
import { Badge, Button, Card, Divider, Text } from '@/components/ui';
import { formatPaise } from '@/lib/format';
import {
  EMPTY_PURCHASE_FILTERS,
  formatDate,
  getPurchasingErrorMessage,
  PURCHASE_STATUS_LABEL,
  PURCHASE_STATUS_TONE,
  SupplierForm,
  useSaveSupplier,
  useSetSupplierStatus,
  useSupplier,
  usePurchaseOrderList,
} from '@/features/purchasing';
import { useThemeColors } from '@/lib/theme';
import { useHasPermission } from '@/store/company-store';

const ICON_SIZE = 18;

interface DetailRowProps {
  icon: 'person-outline' | 'call-outline' | 'mail-outline' | 'location-outline';
  label: string;
  value: string;
}

function DetailRow({ icon, label, value }: DetailRowProps) {
  const colors = useThemeColors();

  return (
    <View className="flex-row items-start gap-3">
      <Ionicons name={icon} size={ICON_SIZE} color={colors.subtle} />
      <View className="flex-1 gap-0.5">
        <Text variant="caption" tone="subtle">
          {label}
        </Text>
        <Text variant="bodySm">{value}</Text>
      </View>
    </View>
  );
}

/**
 * One supplier: who they are, and what has been bought from them.
 *
 * The purchase history is PAGINATED and server-filtered — a supplier of ten
 * years' standing has hundreds of orders, and none of them belong on one screen.
 * No balances or totals: section 68 rules out accounting, and a "total spent"
 * figure would be the first step into it.
 */
export default function SupplierDetailScreen() {
  const router = useRouter();
  const toast = useToast();
  const params = useLocalSearchParams<{ id: string }>();
  const supplierId = params.id;

  const [editing, setEditing] = useState(false);
  const [confirmingDeactivate, setConfirmingDeactivate] = useState(false);

  const canUpdate = useHasPermission('supplier:update');
  const canDelete = useHasPermission('supplier:delete');
  const canReadPurchases = useHasPermission('purchase:read');

  const supplierQuery = useSupplier(supplierId);
  const save = useSaveSupplier();
  const setStatus = useSetSupplierStatus();

  const historyFilters = useMemo(
    () => ({ ...EMPTY_PURCHASE_FILTERS, supplierId: supplierId ?? null }),
    [supplierId],
  );
  const { orders, total, query: historyQuery } = usePurchaseOrderList(historyFilters);

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/suppliers');
  };

  if (supplierQuery.isPending) {
    return (
      <Screen>
        <Header title="Supplier" onBack={goBack} />
        <LoadingState label="Loading supplier" />
      </Screen>
    );
  }

  if (supplierQuery.isError) {
    return (
      <Screen>
        <Header title="Supplier" onBack={goBack} />
        <ErrorState
          description={getPurchasingErrorMessage(supplierQuery.error)}
          onRetry={() => {
            void supplierQuery.refetch();
          }}
        />
      </Screen>
    );
  }

  const supplier = supplierQuery.data;

  if (editing) {
    return (
      <Screen scroll keyboardAvoiding>
        <Header title="Edit supplier" onBack={() => setEditing(false)} />
        <SupplierForm
          supplier={supplier}
          submitLabel="Save changes"
          submitting={save.isPending}
          errorMessage={save.errorMessage}
          onCancel={() => setEditing(false)}
          onSubmit={(input) => {
            save.mutate(
              { id: supplier.id, ...input },
              {
                onSuccess: () => {
                  setEditing(false);
                  toast.success('Supplier updated');
                },
              },
            );
          }}
        />
      </Screen>
    );
  }

  const details: DetailRowProps[] = [];
  if (supplier.contactPerson !== undefined) {
    details.push({ icon: 'person-outline', label: 'Contact', value: supplier.contactPerson });
  }
  if (supplier.phone !== undefined) {
    details.push({ icon: 'call-outline', label: 'Phone', value: supplier.phone });
  }
  if (supplier.email !== undefined) {
    details.push({ icon: 'mail-outline', label: 'Email', value: supplier.email });
  }
  if (supplier.address !== undefined) {
    details.push({ icon: 'location-outline', label: 'Address', value: supplier.address });
  }

  return (
    <Screen scroll>
      <Header
        title={supplier.name}
        onBack={goBack}
        right={
          canUpdate ? (
            <Button label="Edit" size="sm" variant="outline" onPress={() => setEditing(true)} />
          ) : undefined
        }
      />

      <View className="gap-4 py-4">
        {supplier.isActive ? null : (
          <Card padding="md" className="gap-1">
            <Badge label="Inactive" tone="neutral" size="md" />
            <Text variant="caption" tone="muted">
              New purchase orders cannot be placed with this supplier. Existing orders are
              unaffected.
            </Text>
          </Card>
        )}

        {details.length === 0 ? null : (
          <Card padding="md" className="gap-3">
            {details.map((detail, index) => (
              <View key={detail.label} className="gap-3">
                {index === 0 ? null : <Divider />}
                <DetailRow {...detail} />
              </View>
            ))}
          </Card>
        )}

        {supplier.contacts.length === 0 ? null : (
          <View className="gap-2">
            <Text variant="label" weight="semibold" tone="muted">
              OTHER CONTACTS
            </Text>
            <Card padding="md" className="gap-3">
              {supplier.contacts.map((contact, index) => (
                <View key={`${contact.name}-${String(index)}`} className="gap-1">
                  {index === 0 ? null : <Divider />}
                  <Text variant="bodySm" weight="medium">
                    {contact.name}
                  </Text>
                  <Text variant="caption" tone="subtle">
                    {[contact.designation, contact.phone, contact.email]
                      .filter((part): part is string => part !== undefined && part !== '')
                      .join(' · ')}
                  </Text>
                </View>
              ))}
            </Card>
          </View>
        )}

        {supplier.notes === undefined ? null : (
          <View className="gap-2">
            <Text variant="label" weight="semibold" tone="muted">
              NOTES
            </Text>
            <Card padding="md">
              <Text variant="bodySm">{supplier.notes}</Text>
            </Card>
          </View>
        )}

        {canReadPurchases ? (
          <View className="gap-2">
            <Text variant="label" weight="semibold" tone="muted">
              PURCHASE HISTORY{historyQuery.isSuccess ? ` (${String(total)})` : ''}
            </Text>

            <Card padding="none">
              {historyQuery.isPending ? <ListSkeleton label="Loading orders" variant="row" rows={3} /> : null}

              {historyQuery.isSuccess && orders.length === 0 ? (
                <EmptyState
                  icon="receipt-outline"
                  title="No purchase orders yet"
                  description="Orders raised with this supplier will appear here."
                />
              ) : null}

              {orders.map((order, index) => (
                <View key={order.id}>
                  {index === 0 ? null : <Divider />}
                  <Pressable
                    onPress={() =>
                      router.push({ pathname: '/purchases/[id]', params: { id: order.id } })
                    }
                    accessibilityRole="button"
                    accessibilityLabel={order.purchaseOrderNumber}
                    className="min-h-touch-min flex-row items-center gap-3 px-4 py-3 active:bg-surface-secondary"
                  >
                    <View className="flex-1 gap-0.5">
                      <Text variant="bodySm" weight="medium" numberOfLines={1}>
                        {order.purchaseOrderNumber}
                      </Text>
                      <Text variant="caption" tone="subtle">
                        {formatDate(order.orderDate)} · {formatPaise(order.subtotalPaise)}
                      </Text>
                    </View>
                    <Badge
                      label={PURCHASE_STATUS_LABEL[order.status]}
                      tone={PURCHASE_STATUS_TONE[order.status]}
                    />
                  </Pressable>
                </View>
              ))}

              {historyQuery.hasNextPage ? (
                <Pressable
                  onPress={() => void historyQuery.fetchNextPage()}
                  accessibilityRole="button"
                  accessibilityLabel="Load more orders"
                  className="min-h-touch-min items-center justify-center py-3 active:opacity-60"
                >
                  <Text variant="bodySm" tone="primary" weight="medium">
                    {historyQuery.isFetchingNextPage ? 'Loading…' : 'Load more'}
                  </Text>
                </Pressable>
              ) : null}
            </Card>
          </View>
        ) : null}

        {canDelete ? (
          <View className="gap-2 pt-2">
            {setStatus.errorMessage === null ? null : (
              <Text variant="bodySm" tone="destructive">
                {setStatus.errorMessage}
              </Text>
            )}
            <Button
              label={supplier.isActive ? 'Deactivate supplier' : 'Reactivate supplier'}
              variant={supplier.isActive ? 'destructive' : 'outline'}
              loading={setStatus.isPending}
              disabled={setStatus.isPending}
              // Reactivating goes straight through; only the removal asks.
              onPress={() => {
                if (supplier.isActive) setConfirmingDeactivate(true);
                else
                  setStatus.mutate(
                    { id: supplier.id, isActive: true },
                    { onSuccess: () => { toast.success('Supplier reactivated'); } },
                  );
              }}
              fullWidth
            />
            {/* Deactivation, never deletion — an old order must keep resolving. */}
            <Text variant="caption" tone="subtle" className="text-center">
              Suppliers are never deleted. Deactivating only stops new orders.
            </Text>
          </View>
        ) : null}
      </View>

      <ConfirmDialog
        visible={confirmingDeactivate}
        title="Deactivate this supplier?"
        description={`${supplier.name} stays on every past order and can be reactivated at any time. They will stop appearing when somebody raises a new purchase order.`}
        confirmLabel="Deactivate"
        cancelLabel="Keep active"
        loading={setStatus.isPending}
        onCancel={() => { setConfirmingDeactivate(false); }}
        onConfirm={() => {
          setStatus.mutate(
            { id: supplier.id, isActive: false },
            {
              onSuccess: () => { toast.success('Supplier deactivated'); },
              onSettled: () => { setConfirmingDeactivate(false); },
            },
          );
        }}
      />
    </Screen>
  );
}
