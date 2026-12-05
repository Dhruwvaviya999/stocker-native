import { useLocalSearchParams, useRouter } from 'expo-router';
import { View } from 'react-native';

import { LoadingState, useToast } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { Card, Text } from '@/components/ui';
import { useProduct } from '@/features/catalog';
import {
  pickedFromCatalog,
  PurchaseOrderForm,
  useCreatePurchaseOrder,
  type PurchaseOrderSeedLine,
} from '@/features/purchasing';

/**
 * Raising a purchase order.
 *
 * Always creates a DRAFT — submitting is a separate, deliberate act on the
 * detail screen, so committing to a supplier is something somebody chose to do
 * rather than a side effect of filling in a form.
 *
 * ============ ARRIVING FROM A LOW-STOCK SCREEN ============
 * `?variantId=&productId=&label=&quantity=` prefills the first line, so somebody
 * looking at "4 left, reorder at 20" does not have to go and find the item
 * again. The variant is read from the catalog before the form opens, so the
 * line has its purchase price, size and colour exactly as a picked one would.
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
    productId?: string;
    label?: string;
    quantity?: string;
  }>();

  const seeding = (params.variantId ?? '') !== '' && (params.productId ?? '') !== '';
  const productQuery = useProduct(seeding ? params.productId : undefined);

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/purchases');
  };

  // The form takes its lines once, when it mounts, so it waits for the item.
  if (seeding && productQuery.isPending) {
    return (
      <Screen>
        <Header title="New purchase order" onBack={goBack} />
        <LoadingState label="Loading item" />
      </Screen>
    );
  }

  const product = productQuery.data;
  const variant = product?.variants.find(
    (entry) => entry.id === params.variantId && entry.isActive,
  );
  const seedLine: PurchaseOrderSeedLine | undefined =
    product === undefined || variant === undefined
      ? undefined
      : { variant: pickedFromCatalog(product, variant), quantity: params.quantity ?? '' };

  // Asked for and not added: the form still opens, and says why it is empty.
  const itemName = params.label ?? 'The item';
  const seedNotice =
    !seeding || seedLine !== undefined
      ? null
      : productQuery.isError
        ? `Couldn't load ${itemName}. Add it with Add item.`
        : `${itemName} is no longer on sale, so it was not added.`;

  return (
    <Screen scroll keyboardAvoiding>
      <Header title="New purchase order" onBack={goBack} />
      {seedNotice === null ? null : (
        <View className="px-gutter pt-4">
          <Card padding="md">
            <Text variant="bodySm" tone="warning" accessibilityRole="alert">
              {seedNotice}
            </Text>
          </Card>
        </View>
      )}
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
