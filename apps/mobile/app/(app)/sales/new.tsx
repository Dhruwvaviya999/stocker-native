import { useRouter } from 'expo-router';

import { useToast } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { SaleForm, useCreateSale, type SaleInput } from '@/features/sales';

/**
 * Recording a sale.
 *
 * Always creates a DRAFT — confirming is a separate, deliberate act on the
 * detail screen, and fulfilling is a third. Nothing here moves stock.
 */
export default function NewSaleScreen() {
  const router = useRouter();
  const toast = useToast();
  const create = useCreateSale();

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/sales');
  };

  return (
    <Screen scroll keyboardAvoiding>
      <Header title="New sale" onBack={goBack} />
      <SaleForm
        submitLabel="Save draft"
        submitting={create.isPending}
        errorMessage={create.errorMessage}
        onCancel={goBack}
        onSubmit={(output) => {
          // A null customer is DROPPED rather than sent: on a create, an absent
          // customer already means walk-in, and the server's DTO takes a mongo
          // id or nothing at all.
          const input: SaleInput = { items: output.items };
          if (output.customer !== null) input.customer = output.customer;
          if (output.notes !== undefined) input.notes = output.notes;

          create.mutate(input, {
            onSuccess: (sale) => {
              // Replaced, not pushed, so "back" returns to the list rather than
              // to a form that would create a second sale if resubmitted.
              toast.success('Sale created', sale.salesOrderNumber);
              router.replace({ pathname: '/sales/[id]', params: { id: sale.id } });
            },
          });
        }}
      />
    </Screen>
  );
}
