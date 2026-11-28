import { useLocalSearchParams, useRouter } from 'expo-router';

import { EmptyState, ErrorState, LoadingState, useToast } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { ProductForm, useProduct, useUpdateProduct } from '@/features/catalog';
import { useHasPermission } from '@/store/company-store';

const UPDATE_PRODUCT = 'product:update';

export default function EditProductScreen() {
  const router = useRouter();
  const toast = useToast();
  const { id } = useLocalSearchParams<{ id: string }>();
  const canUpdate = useHasPermission(UPDATE_PRODUCT);

  const product = useProduct(id);
  const updateProduct = useUpdateProduct();

  if (!canUpdate) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <Header title="Edit product" onBack={() => router.back()} />
        <EmptyState
          icon="lock-closed-outline"
          title="Not available"
          description="Only managers and administrators can edit products."
        />
      </Screen>
    );
  }

  if (product.isPending) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <Header title="Edit product" onBack={() => router.back()} />
        <LoadingState label="Loading product" />
      </Screen>
    );
  }

  if (product.isError || product.data === undefined) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <Header title="Edit product" onBack={() => router.back()} />
        <ErrorState
          title="Couldn't load this product"
          onRetry={() => {
            void product.refetch();
          }}
        />
      </Screen>
    );
  }

  return (
    <Screen scroll padded keyboardAvoiding edges={['top', 'bottom']}>
      <Header
        title="Edit product"
        subtitle={product.data.articleNo}
        onBack={() => router.back()}
      />

      <ProductForm
        product={product.data}
        submitting={updateProduct.isPending}
        errorMessage={updateProduct.errorMessage}
        onSubmit={(input) => {
          if (id === undefined) return;
          updateProduct.mutate(
            { id, ...input },
            // Back to the detail screen, which the mutation has already
            // refreshed from the response — no second fetch.
            {
              onSuccess: () => {
                toast.success('Product updated');
                router.back();
              },
            },
          );
        }}
      />
    </Screen>
  );
}
