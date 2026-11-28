import { useLocalSearchParams, useRouter } from 'expo-router';

import { ErrorState, LoadingState, useToast } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import {
  canEdit,
  getPurchasingErrorMessage,
  PurchaseOrderForm,
  usePurchaseOrder,
  useUpdatePurchaseOrder,
} from '@/features/purchasing';

/**
 * Editing a DRAFT purchase order.
 *
 * The server refuses anything past DRAFT, and this screen refuses to render the
 * form for one — so a stale deep link cannot present editable fields for an
 * order that has already been placed with a supplier.
 */
export default function EditPurchaseOrderScreen() {
  const router = useRouter();
  const toast = useToast();
  const params = useLocalSearchParams<{ id: string }>();
  const orderQuery = usePurchaseOrder(params.id);
  const update = useUpdatePurchaseOrder();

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
        <Header title="Edit order" onBack={goBack} />
        <LoadingState label="Loading purchase order" />
      </Screen>
    );
  }

  if (orderQuery.isError) {
    return (
      <Screen>
        <Header title="Edit order" onBack={goBack} />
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

  if (!canEdit(order.status)) {
    return (
      <Screen>
        <Header title="Edit order" onBack={goBack} />
        <ErrorState
          title="This order can no longer be edited"
          description="Only drafts are editable. Once an order is placed with a supplier its terms are fixed."
        />
      </Screen>
    );
  }

  return (
    <Screen scroll keyboardAvoiding>
      <Header title={`Edit ${order.purchaseOrderNumber}`} onBack={goBack} />
      <PurchaseOrderForm
        order={order}
        submitLabel="Save changes"
        submitting={update.isPending}
        errorMessage={update.errorMessage}
        onCancel={goBack}
        onSubmit={(input) => {
          update.mutate(
            { id: order.id, ...input },
            {
              onSuccess: () => {
                toast.success('Order updated');
                goBack();
              },
            },
          );
        }}
      />
    </Screen>
  );
}
