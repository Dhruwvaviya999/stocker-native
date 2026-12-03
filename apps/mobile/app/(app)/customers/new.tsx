import { useRouter } from 'expo-router';

import { useToast } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { CustomerForm, useSaveCustomer } from '@/features/sales';

/**
 * Adding a customer.
 *
 * Reachable from the customer list and, more usefully, from the middle of a sale
 * — somebody standing at a counter finds out a name is worth keeping while they
 * are already recording the sale, not before.
 */
export default function NewCustomerScreen() {
  const router = useRouter();
  const toast = useToast();
  const save = useSaveCustomer();

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/customers');
  };

  return (
    <Screen scroll keyboardAvoiding>
      <Header title="New customer" onBack={goBack} />
      <CustomerForm
        submitLabel="Save customer"
        submitting={save.isPending}
        errorMessage={save.errorMessage}
        onCancel={goBack}
        onSubmit={(input) => {
          save.mutate(input, {
            onSuccess: (customer) => {
              // Replaced, not pushed, so "back" returns to the list rather than
              // to a form that would create a second record if resubmitted.
              toast.success('Customer added', customer.name);
              router.replace({ pathname: '/customers/[id]', params: { id: customer.id } });
            },
          });
        }}
      />
    </Screen>
  );
}
