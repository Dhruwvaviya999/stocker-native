import { useLocalSearchParams, useRouter } from 'expo-router';

import { ErrorState } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { useProduct } from '@/features/catalog';
import { OpeningStockForm } from '@/features/inventory';

/**
 * Opening stock for one product: `?productId=...`, opened from the product page.
 *
 * A full screen rather than a sheet, because it is a list of fields as long as
 * the article has sizes, and a sheet must not hold a list.
 */
export default function OpeningStockScreen() {
  const router = useRouter();
  const { productId } = useLocalSearchParams<{ productId?: string }>();
  // Cached: the form reads the same query, so this costs no second request.
  const product = useProduct(productId);

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    // A deep link straight into this screen has nothing to go back to.
    router.replace('/products');
  };

  if (productId === undefined || productId === '') {
    return (
      <Screen>
        <Header title="Opening stock" onBack={goBack} />
        <ErrorState
          title="That link is not valid"
          description="Go back and try again from the product."
        />
      </Screen>
    );
  }

  return (
    <Screen scroll keyboardAvoiding>
      <Header
        title="Opening stock"
        {...(product.data === undefined
          ? {}
          : { subtitle: `${product.data.articleName} · ${product.data.articleNo}` })}
        onBack={goBack}
      />
      <OpeningStockForm productId={productId} onDone={goBack} />
    </Screen>
  );
}
