/** Public surface of the catalog slice. */

export {
  addProductVariant,
  createBrand,
  createCategory,
  createProduct,
  deactivateProductVariant,
  fetchBrands,
  fetchCategories,
  fetchProduct,
  fetchProducts,
  setBrandStatus,
  setCategoryStatus,
  setProductStatus,
  updateBrand,
  updateCategory,
  updateProduct,
  updateProductVariant,
  type Page,
  type ProductInput,
  type ProductPageQuery,
  type TaxonomyQuery,
  type VariantInput,
} from './api';

export { EntityPicker, type EntityKind, type EntityPickerProps } from './entity-picker';

export { formatPaise, inputToPaise, MAX_PRICE_PAISE, paiseToInput } from '@/lib/format';

export { ProductCard, type ProductCardProps } from './product-card';

export { ProductForm, type PendingVariant, type ProductFormProps } from './product-form';

export {
  ProductFilterSheet,
  type ProductFilterSheetProps,
} from './product-filter-sheet';

export {
  BARCODE_MESSAGE,
  BARCODE_PATTERN,
  EMPTY_VARIANT_FORM,
  productFormSchema,
  taxonomySchema,
  variantFormSchema,
  type ProductFormValues,
  type TaxonomyFormValues,
  type VariantFormValues,
} from './schemas';

export {
  countActiveFilters,
  DEFAULT_PRODUCT_SORT,
  EMPTY_PRODUCT_FILTERS,
  PRODUCT_SORT_LABEL,
  PRODUCT_SORTS,
  PRODUCT_UNIT_LABEL,
  PRODUCT_UNIT_OPTIONS,
  brandSchema,
  categorySchema,
  productDetailSchema,
  productListItemSchema,
  productVariantSchema,
  type Brand,
  type CatalogRef,
  type Category,
  type PaginationMeta,
  type ProductDetail,
  type ProductFilters,
  type ProductImage,
  type ProductListItem,
  type ProductSort,
  type ProductUnit,
  type ProductVariant,
} from './types';

export {
  useBrands,
  useCategories,
  useCreateBrand,
  useCreateCategory,
  useCreateProduct,
  useDeactivateVariant,
  useProduct,
  useProductList,
  useSaveVariant,
  useSetBrandStatus,
  useSetCategoryStatus,
  useSetProductStatus,
  useUpdateBrand,
  useUpdateCategory,
  useUpdateProduct,
  type CatalogMutationResult,
  type ProductListResult,
  type TaxonomyInput,
  type TaxonomyUpdate,
} from './use-catalog';

export { TaxonomyScreen, type TaxonomyScreenProps } from './taxonomy-screen';

export { VariantEditor, type VariantDraft, type VariantEditorProps } from './variant-editor';
export { VariantsTable, type VariantsStock, type VariantsTableProps } from './variants-table';

export {
  DEFAULT_SIZE_TYPE,
  formatVariantLabel,
  normalizeVariantColor,
  normalizeVariantSize,
  SIZE_TYPE_LABEL,
  SIZE_TYPES,
  sizeTypeSchema,
  type SizeType,
  type VariantAttributes,
} from './variant-label';
export { SizeTypeChips, type SizeTypeChipsProps } from './size-type-chips';
