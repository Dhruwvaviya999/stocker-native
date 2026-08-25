import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';

import { ErrorState, LoadingState } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import {
  canReturn,
  getSalesErrorMessage,
  SaleStockForm,
  useSale,
  type SaleDetail,
} from '@/features/sales';

/**
 * Taking a fulfilled sale back.
 *
 * A dedicated screen for the same reasons as fulfilment, and one more: a return
 * is a reversal somebody will be asked about later, so it is recorded
 * deliberately, with its own ledger entry, rather than tucked behind an "undo".
 */
export default function ReturnSaleScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const saleQuery = useSale(params.id);

  /** Pinned on open, for the reason spelled out in `sales/fulfil.tsx`. */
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
        <Header title="Return sale" onBack={goBack} />
        <LoadingState label="Loading sale" />
      </Screen>
    );
  }

  if (saleQuery.isError) {
    return (
      <Screen>
        <Header title="Return sale" onBack={goBack} />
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

  if (!canReturn(sale.status)) {
    return (
      <Screen>
        <Header title="Return sale" onBack={goBack} />
        <ErrorState
          title="This sale cannot be returned"
          description="Only a fulfilled sale can be returned — goods can come back only if they went out."
        />
      </Screen>
    );
  }

  return (
    <Screen scroll keyboardAvoiding>
      <Header title="Return sale" onBack={goBack} />
      <SaleStockForm sale={sale} mode="return" onDone={goBack} />
    </Screen>
  );
}
