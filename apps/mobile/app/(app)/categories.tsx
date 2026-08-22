import { useRouter } from 'expo-router';
import { useState } from 'react';

import { TaxonomyScreen, useCategories, useCreateCategory, useUpdateCategory } from '@/features/catalog';

export default function CategoriesScreen() {
  const router = useRouter();
  const [search, setSearch] = useState('');

  const query = useCategories(search);
  const create = useCreateCategory();
  const update = useUpdateCategory();

  return (
    <TaxonomyScreen
      title="Categories"
      noun="category"
      nounPlural="categories"
      createPermission="category:create"
      updatePermission="category:update"
      query={query}
      onSearchChange={setSearch}
      create={create}
      update={update}
      onBack={() => router.back()}
    />
  );
}
