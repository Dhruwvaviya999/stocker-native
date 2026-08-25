import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';

import { ErrorState, LoadingState } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import {
  canFulfil,
  getSalesErrorMessage,
  SaleStockForm,
  useSale,
  type SaleDetail,
} from '@/features/sales';

/**
 * Issuing the goods for a sale.
 *
 * A dedicated screen rather than a sheet on the detail page: this is the point
 * at which stock actually leaves the business, it has its own confirmation step,
 * and it deserves the room to show what is about to move.
 */
export default function FulfilSaleScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const saleQuery = useSale(params.id);

  /**
   * The sale AS IT WAS WHEN THIS SCREEN OPENED, pinned deliberately.
   *
   * A successful fulfilment writes the updated sale straight into this query's
   * cache entry — that is the point of it, so every other screen is correct
   * immediately. But the guard below reads the same entry, and re-running it
   * against the new status would replace the receipt somebody is still reading
   * with "this sale cannot be fulfilled", a second after they fulfilled it.
   *
   * The guard exists to stop a stale deep link from offering an impossible
   * action, which is a question about the moment the screen opened. Pinning says
   * exactly that. The receipt itself renders the SERVER's copy of the sale, so
   * nothing stale is ever presented as the outcome.
   */
  const [opened, setOpened] = useState<SaleDetail | null>(null);
  if (opened === null && saleQuery.data !== undefined) {
    setOpened(saleQuery.data);
  }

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
        <Header title="Fulfil sale" onBack={goBack} />
        <LoadingState label="Loading sale" />
      </Screen>
    );
  }

  if (saleQuery.isError) {
    return (
      <Screen>
        <Header title="Fulfil sale" onBack={goBack} />
        <ErrorState
          description={getSalesErrorMessage(saleQuery.error)}
          onRetry={() => {
            void saleQuery.refetch();
          }}
        />
      </Screen>
    );
  }

  const sale = opened ?? saleQuery.data;

  if (!canFulfil(sale.status)) {
    return (
      <Screen>
        <Header title="Fulfil sale" onBack={goBack} />
        <ErrorState
          title="This sale cannot be fulfilled"
          description="Only a confirmed sale can have its goods issued. A draft has to be confirmed first, and a sale that has already been fulfilled cannot be fulfilled again."
        />
      </Screen>
    );
  }

  return (
    <Screen scroll keyboardAvoiding>
      <Header title="Fulfil sale" onBack={goBack} />
      <SaleStockForm sale={sale} mode="fulfil" onDone={goBack} />
    </Screen>
  );
}
