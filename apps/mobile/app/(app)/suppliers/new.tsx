import { useRouter } from 'expo-router';

import { Header, Screen } from '@/components/layout';
import { SupplierForm, useSaveSupplier } from '@/features/purchasing';

/** Creating a supplier. The form is shared with the edit screen. */
export default function NewSupplierScreen() {
  const router = useRouter();
  const save = useSaveSupplier();

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/suppliers');
  };

  return (
    <Screen scroll keyboardAvoiding>
      <Header title="New supplier" onBack={goBack} />
      <SupplierForm
        submitLabel="Create supplier"
        submitting={save.isPending}
        errorMessage={save.errorMessage}
        onCancel={goBack}
        onSubmit={(input) => {
          save.mutate(input, {
            onSuccess: (supplier) => {
              // Straight to the supplier just created, replacing the form so
              // "back" returns to the list rather than to an empty form.
              router.replace({ pathname: '/suppliers/[id]', params: { id: supplier.id } });
            },
          });
        }}
      />
    </Screen>
  );
}
