import { useLocalSearchParams, useRouter } from 'expo-router';

import { ErrorState, LoadingState, useToast } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import {
  canEdit,
  getSalesErrorMessage,
  SaleForm,
  useSale,
  useUpdateSale,
} from '@/features/sales';

/**
 * Editing a DRAFT sale.
 *
 * The server refuses anything past DRAFT, and this screen refuses to render the
 * form for one — so a stale deep link cannot present editable fields for a sale
 * that has already been agreed with a customer, or whose goods have gone.
 */
export default function EditSaleScreen() {
  const router = useRouter();
  const toast = useToast();
  const params = useLocalSearchParams<{ id: string }>();
  const saleQuery = useSale(params.id);
  const update = useUpdateSale();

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
        <Header title="Edit sale" onBack={goBack} />
        <LoadingState label="Loading sale" />
      </Screen>
    );
  }

  if (saleQuery.isError) {
    return (
      <Screen>
        <Header title="Edit sale" onBack={goBack} />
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

  if (!canEdit(sale.status)) {
    return (
      <Screen>
        <Header title="Edit sale" onBack={goBack} />
        <ErrorState
          title="This sale can no longer be edited"
          description="Only drafts are editable. Once a sale is confirmed its lines are fixed."
        />
      </Screen>
    );
  }

  return (
    <Screen scroll keyboardAvoiding>
      <Header title={`Edit ${sale.salesOrderNumber}`} onBack={goBack} />
      <SaleForm
        sale={sale}
        submitLabel="Save changes"
        submitting={update.isPending}
        errorMessage={update.errorMessage}
        onCancel={goBack}
        onSubmit={(output) => {
          // `customer` is sent AS IS, null included: on an edit, null is the only
          // way to say "this is a walk-in after all" and clear a customer that is
          // already on the sale. Dropping it would silently leave the old one.
          update.mutate(
            {
              id: sale.id,
              customer: output.customer,
              items: output.items,
              ...(output.notes === undefined ? {} : { notes: output.notes }),
            },
            {
              onSuccess: () => {
                toast.success('Sale updated');
                goBack();
              },
            },
          );
        }}
      />
    </Screen>
  );
}
