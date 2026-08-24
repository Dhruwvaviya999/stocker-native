import { useLocalSearchParams, useRouter } from 'expo-router';

import { ErrorState, LoadingState } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import {
  canReceive,
  getPurchasingErrorMessage,
  ReceiveForm,
  usePurchaseOrder,
} from '@/features/purchasing';

/**
 * Receiving goods against a purchase order.
 *
 * A dedicated screen rather than a sheet on the detail page: this is the highest
 * impact action in the module, it needs room for a line per item, and it has its
 * own confirmation step.
 */
export default function ReceivePurchaseOrderScreen() {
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
        <Header title="Receive goods" onBack={goBack} />
        <LoadingState label="Loading purchase order" />
      </Screen>
    );
  }

  if (orderQuery.isError) {
    return (
      <Screen>
        <Header title="Receive goods" onBack={goBack} />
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

  if (!canReceive(order.status)) {
    return (
      <Screen>
        <Header title="Receive goods" onBack={goBack} />
        <ErrorState
          title="Goods cannot be received"
          description="Only a placed order that is not yet complete can take a delivery."
        />
      </Screen>
    );
  }

  return (
    <Screen scroll keyboardAvoiding>
      <Header title="Receive goods" onBack={goBack} />
      <ReceiveForm order={order} onDone={goBack} />
    </Screen>
  );
}
