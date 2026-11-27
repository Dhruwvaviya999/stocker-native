import { useLocalSearchParams, useRouter } from 'expo-router';

import { ErrorState, LoadingState } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import {
  canReturnToSupplier,
  getPurchasingErrorMessage,
  ReturnForm,
  usePurchaseOrder,
} from '@/features/purchasing';

/**
 * Returning received goods to the supplier against a purchase order.
 *
 * A dedicated screen like receiving: it moves stock, needs a line per item, and
 * has its own confirmation step.
 */
export default function ReturnPurchaseOrderScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const orderQuery = usePurchaseOrder(params.id);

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
        <Header title="Return to supplier" onBack={goBack} />
        <LoadingState label="Loading purchase order" />
      </Screen>
    );
  }

  if (orderQuery.isError) {
    return (
      <Screen>
        <Header title="Return to supplier" onBack={goBack} />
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

  if (!canReturnToSupplier(order)) {
    return (
      <Screen>
        <Header title="Return to supplier" onBack={goBack} />
        <ErrorState
          title="Nothing can be returned"
          description="Goods can only be returned on a purchase order that has received stock not already sent back."
        />
      </Screen>
    );
  }

  return (
    <Screen scroll keyboardAvoiding>
      <Header title="Return to supplier" onBack={goBack} />
      <ReturnForm order={order} onDone={goBack} />
    </Screen>
  );
}
