import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { EmptyState, ErrorState, ListSkeleton, LoadingState, useToast } from '@/components/feedback';
import { ConfirmDialog } from '@/components/overlay';
import { Header, Screen } from '@/components/layout';
import { Badge, Button, Card, Divider, Pressable, Text } from '@/components/ui';
import { formatPaise } from '@/lib/format';
import {
  CustomerForm,
  customerLabel,
  formatDate,
  getSalesErrorMessage,
  SALE_STATUS_LABEL,
  SALE_STATUS_TONE,
  useCustomer,
  useCustomerSales,
  useSaveCustomer,
  useSetCustomerStatus,
} from '@/features/sales';
import { useThemeColors } from '@/lib/theme';
import { useHasPermission } from '@/store/company-store';

const ICON_SIZE = 18;

interface DetailRowProps {
  icon: 'call-outline' | 'mail-outline' | 'location-outline' | 'document-text-outline';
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
 * One customer: who they are, and what they have bought.
 *
 * The sales history is PAGINATED and server-filtered — a regular of ten years'
 * standing has hundreds of sales, and none of them belong on one screen at once.
 * No balances or totals: that is accounting, and a "total spent" figure would be
 * the first step into it.
 */
export default function CustomerDetailScreen() {
  const router = useRouter();
  const toast = useToast();
  const params = useLocalSearchParams<{ id: string }>();
  const customerId = params.id;

  const [editing, setEditing] = useState(false);
  const [confirmingDeactivate, setConfirmingDeactivate] = useState(false);

  const customerQuery = useCustomer(customerId);
  const { sales, total, query: salesQuery } = useCustomerSales(customerId);
  const save = useSaveCustomer();
  const setStatus = useSetCustomerStatus();

  // Permissions gate what is OFFERED. The server checks again on every request.
  const canUpdate = useHasPermission('customer:update');
  const canDeactivate = useHasPermission('customer:delete');
  const canReadSales = useHasPermission('sale:read');

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/customers');
  };

  if (customerQuery.isPending) {
    return (
      <Screen>
        <Header title="Customer" onBack={goBack} />
        <LoadingState label="Loading customer" />
      </Screen>
    );
  }

  if (customerQuery.isError) {
    return (
      <Screen>
        <Header title="Customer" onBack={goBack} />
        <ErrorState
          description={getSalesErrorMessage(customerQuery.error)}
          onRetry={() => {
            void customerQuery.refetch();
          }}
        />
      </Screen>
    );
  }

  const customer = customerQuery.data;

  if (editing) {
    return (
      <Screen scroll keyboardAvoiding>
        <Header title={`Edit ${customer.name}`} onBack={() => setEditing(false)} />
        <CustomerForm
          customer={customer}
          submitLabel="Save changes"
          submitting={save.isPending}
          errorMessage={save.errorMessage}
          onCancel={() => setEditing(false)}
          onSubmit={(input) => {
            save.mutate(
              { id: customer.id, ...input },
              {
                onSuccess: () => {
                  setEditing(false);
                  toast.success('Customer updated');
                },
              },
            );
          }}
        />
      </Screen>
    );
  }

  const contactRows = [
    customer.phone === undefined
      ? null
      : { key: 'phone', icon: 'call-outline' as const, label: 'Phone', value: customer.phone },
    customer.email === undefined
      ? null
      : { key: 'email', icon: 'mail-outline' as const, label: 'Email', value: customer.email },
    customer.address === undefined
      ? null
      : {
          key: 'address',
          icon: 'location-outline' as const,
          label: 'Address',
          value: customer.address,
        },
    customer.notes === undefined
      ? null
      : {
          key: 'notes',
          icon: 'document-text-outline' as const,
          label: 'Notes',
          value: customer.notes,
        },
  ].filter((row): row is NonNullable<typeof row> => row !== null);

  return (
    <Screen scroll>
      <Header
        title={customer.name}
        subtitle={customer.isActive ? undefined : 'Inactive'}
        onBack={goBack}
        right={
          canUpdate ? (
            <Button label="Edit" size="sm" variant="ghost" onPress={() => setEditing(true)} />
          ) : undefined
        }
      />

      <View className="gap-4 py-4">
        {customer.isActive ? null : (
          <Card padding="md" className="gap-1">
            <Badge label="Inactive" tone="neutral" />
            <Text variant="bodySm" tone="muted">
              New sales cannot be recorded against this customer. Their existing sales are
              unaffected and still resolve.
            </Text>
          </Card>
        )}

        {contactRows.length === 0 ? (
          <Card padding="md">
            <Text variant="bodySm" tone="muted">
              Only a name is on file. That is enough to record a sale.
            </Text>
          </Card>
        ) : (
          <Card padding="md" className="gap-3">
            {contactRows.map((row, index) => (
              <View key={row.key} className="gap-3">
                {index === 0 ? null : <Divider />}
                <DetailRow icon={row.icon} label={row.label} value={row.value} />
              </View>
            ))}
          </Card>
        )}

        {/* --------------------------------------------------------------- */}
        {/* Sales history                                                    */}
        {/* --------------------------------------------------------------- */}

        {canReadSales ? (
          <View className="gap-2">
            <View className="flex-row items-center justify-between">
              <Text variant="label" weight="semibold" tone="muted">
                SALES
              </Text>
              {salesQuery.isSuccess ? (
                <Text variant="caption" tone="subtle">
                  {total} total
                </Text>
              ) : null}
            </View>

            <Card padding="none">
              {salesQuery.isPending ? <ListSkeleton label="Loading sales" variant="row" rows={3} /> : null}

              {salesQuery.isSuccess && sales.length === 0 ? (
                <EmptyState
                  icon="cart-outline"
                  title="Nothing bought yet"
                  description="Every sale recorded against this customer will appear here."
                />
              ) : null}

              {sales.map((sale, index) => (
                <View key={sale.id}>
                  {index === 0 ? null : <Divider />}
                  <Pressable
                    onPress={() =>
                      router.push({ pathname: '/sales/[id]', params: { id: sale.id } })
                    }
                    accessibilityRole="button"
                    accessibilityLabel={`${sale.salesOrderNumber}, ${SALE_STATUS_LABEL[sale.status]}`}
                    accessibilityHint="Opens this sale"
                    className="min-h-touch-min gap-2 p-4 active:bg-surface-secondary"
                  >
                    <View className="flex-row items-center justify-between gap-3">
                      <Text variant="bodySm" weight="medium" numberOfLines={1}>
                        {sale.salesOrderNumber}
                      </Text>
                      <Badge
                        label={SALE_STATUS_LABEL[sale.status]}
                        tone={SALE_STATUS_TONE[sale.status]}
                        size="sm"
                      />
                    </View>
                    <View className="flex-row items-center justify-between gap-3">
                      <Text variant="caption" tone="subtle">
                        {formatDate(sale.orderDate)} · {sale.itemCount} item
                        {sale.itemCount === 1 ? '' : 's'}
                      </Text>
                      <Text variant="bodySm" weight="semibold">
                        {formatPaise(sale.subtotalPaise)}
                      </Text>
                    </View>
                  </Pressable>
                </View>
              ))}

              {salesQuery.hasNextPage ? (
                <>
                  <Divider />
                  <Button
                    label="Load more"
                    variant="ghost"
                    loading={salesQuery.isFetchingNextPage}
                    onPress={() => {
                      void salesQuery.fetchNextPage();
                    }}
                    fullWidth
                  />
                </>
              ) : null}
            </Card>
          </View>
        ) : null}

        {/* --------------------------------------------------------------- */}
        {/* Status                                                           */}
        {/* --------------------------------------------------------------- */}

        {setStatus.errorMessage === null ? null : (
          <Card padding="md">
            <Text variant="bodySm" tone="destructive">
              {setStatus.errorMessage}
            </Text>
          </Card>
        )}

        {canDeactivate ? (
          <View className="gap-2">
            <Button
              label={customer.isActive ? 'Deactivate customer' : 'Reactivate customer'}
              variant={customer.isActive ? 'destructive' : 'outline'}
              loading={setStatus.isPending}
              disabled={setStatus.isPending}
              /*
               * Reactivating is not destructive and goes straight through.
               * Deactivating removes the customer from every picker in the app,
               * so it asks first — the button sits at the bottom of a scrolling
               * screen, which is where a thumb lands.
               */
              onPress={() => {
                if (customer.isActive) setConfirmingDeactivate(true);
                else
                  setStatus.mutate(
                    { id: customer.id, isActive: true },
                    { onSuccess: () => { toast.success('Customer reactivated'); } },
                  );
              }}
              fullWidth
            />
            {/*
              Said plainly because "delete" is what somebody expects to find, and
              its absence is deliberate: a customer with sales history has to keep
              resolving, or every sale that names them becomes unreadable.
            */}
            <Text variant="caption" tone="subtle" className="text-center">
              Customers are never deleted. Deactivating stops new sales while leaving their history
              intact.
            </Text>
          </View>
        ) : null}

        <Text variant="caption" tone="subtle" className="text-center">
          {customerLabel(customer)} · added {formatDate(customer.createdAt)}
        </Text>
      </View>

      {/*
        The description leads with what is PRESERVED, because that is the part
        people are afraid of. Deactivating a customer with sales history reads
        as deleting them until somebody says otherwise.
      */}
      <ConfirmDialog
        visible={confirmingDeactivate}
        title="Deactivate this customer?"
        description={`${customer.name} stays on every past sale and can be reactivated at any time. They will stop appearing when somebody starts a new sale.`}
        confirmLabel="Deactivate"
        cancelLabel="Keep active"
        loading={setStatus.isPending}
        onCancel={() => { setConfirmingDeactivate(false); }}
        onConfirm={() => {
          setStatus.mutate(
            { id: customer.id, isActive: false },
            {
              onSuccess: () => { toast.success('Customer deactivated'); },
              onSettled: () => { setConfirmingDeactivate(false); },
            },
          );
        }}
      />
    </Screen>
  );
}
