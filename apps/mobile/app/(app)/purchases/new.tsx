import { useLocalSearchParams, useRouter } from 'expo-router';

import { useToast } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { PurchaseOrderForm, useCreatePurchaseOrder } from '@/features/purchasing';

/**
 * Raising a purchase order.
 *
 * Always creates a DRAFT — submitting is a separate, deliberate act on the
 * detail screen, so committing to a supplier is something somebody chose to do
 * rather than a side effect of filling in a form.
 *
 * ============ ARRIVING FROM A LOW-STOCK SCREEN ============
 * `?variantId=&label=&quantity=` prefills the first line, so somebody looking
 * at "4 left, reorder at 20" does not have to go and find the item again.
 *
 * It PREFILLS AND STOPS. No supplier is chosen — there is no authoritative
 * preferred supplier in the model, and inventing one would put a name against
 * a commitment nobody made — and nothing is submitted. The form is exactly the
 * form somebody would have filled in, with the tedious part already done.
 * =========================================================
 */
export default function NewPurchaseOrderScreen() {
  const router = useRouter();
  const toast = useToast();
  const create = useCreatePurchaseOrder();

  const params = useLocalSearchParams<{
    variantId?: string;
    label?: string;
    articleNo?: string;
    sku?: string;
    variantLabel?: string;
    quantity?: string;
  }>();

  const seedLine =
    params.variantId === undefined || params.variantId === ''
      ? undefined
      : {
          variantId: params.variantId,
          label: params.label ?? 'Selected item',
          articleNo: params.articleNo ?? '',
          sku: params.sku ?? '',
          variantLabel: params.variantLabel ?? '',
          quantity: params.quantity ?? '',
        };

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
        seedLine={seedLine}
        submitLabel="Save draft"
        submitting={create.isPending}
        errorMessage={create.errorMessage}
        onCancel={goBack}
        onSubmit={(input) => {
          create.mutate(input, {
            onSuccess: (order) => {
              // Replaced, not pushed, so "back" returns to the list rather than
              // to a form that would create a second order if resubmitted.
              toast.success('Purchase order created', order.purchaseOrderNumber);
              router.replace({ pathname: '/purchases/[id]', params: { id: order.id } });
            },
          });
        }}
      />
    </Screen>
  );
}
