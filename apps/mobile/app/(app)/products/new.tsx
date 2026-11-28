import { useRouter } from 'expo-router';

import { EmptyState, useToast } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { ProductForm, useCreateProduct } from '@/features/catalog';
import { useHasPermission } from '@/store/company-store';

const CREATE_PRODUCT = 'product:create';

export default function NewProductScreen() {
  const router = useRouter();
  const toast = useToast();
  const canCreate = useHasPermission(CREATE_PRODUCT);
  const createProduct = useCreateProduct();

  if (!canCreate) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <Header title="New product" onBack={() => router.back()} />
        <EmptyState
          icon="lock-closed-outline"
          title="Not available"
          description="Only managers and administrators can add products."
        />
      </Screen>
    );
  }

  return (
    <Screen scroll padded keyboardAvoiding edges={['top', 'bottom']}>
      <Header
        title="New product"
        subtitle="Add an article to the catalog"
        onBack={() => router.back()}
      />

      <ProductForm
        submitting={createProduct.isPending}
        errorMessage={createProduct.errorMessage}
        onSubmit={(input) => {
          createProduct.mutate(input, {
            onSuccess: (product) => {
              // `replace`, so backing out of the new product does not return to
              // an empty form that would create a duplicate.
              toast.success('Product created', product.articleName);
              router.replace({ pathname: '/products/[id]', params: { id: product.id } });
            },
          });
        }}
      />
    </Screen>
  );
}
