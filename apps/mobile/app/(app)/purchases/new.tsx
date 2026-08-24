import { useRouter } from 'expo-router';

import { Header, Screen } from '@/components/layout';
import { PurchaseOrderForm, useCreatePurchaseOrder } from '@/features/purchasing';

/**
 * Raising a purchase order.
 *
 * Always creates a DRAFT — submitting is a separate, deliberate act on the
 * detail screen, so committing to a supplier is something somebody chose to do
 * rather than a side effect of filling in a form.
 */
export default function NewPurchaseOrderScreen() {
  const router = useRouter();
  const create = useCreatePurchaseOrder();

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/purchases');
  };

  return (
    <Screen scroll keyboardAvoiding>
      <Header title="New purchase order" onBack={goBack} />
      <PurchaseOrderForm
        submitLabel="Save draft"
        submitting={create.isPending}
        errorMessage={create.errorMessage}
        onCancel={goBack}
        onSubmit={(input) => {
          create.mutate(input, {
            onSuccess: (order) => {
              // Replaced, not pushed, so "back" returns to the list rather than
              // to a form that would create a second order if resubmitted.
              router.replace({ pathname: '/purchases/[id]', params: { id: order.id } });
            },
          });
        }}
      />
    </Screen>
  );
}
