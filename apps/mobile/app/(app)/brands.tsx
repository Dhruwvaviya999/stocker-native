import { useRouter } from 'expo-router';
import { useState } from 'react';

import { TaxonomyScreen, useBrands, useCreateBrand, useUpdateBrand } from '@/features/catalog';

export default function BrandsScreen() {
  const router = useRouter();
  const [search, setSearch] = useState('');

  const query = useBrands(search);
  const create = useCreateBrand();
  const update = useUpdateBrand();

  return (
    <TaxonomyScreen
      title="Brands"
      noun="brand"
      nounPlural="brands"
      createPermission="brand:create"
      updatePermission="brand:update"
      query={query}
      onSearchChange={setSearch}
      create={create}
      update={update}
      onBack={() => router.back()}
    />
  );
}
