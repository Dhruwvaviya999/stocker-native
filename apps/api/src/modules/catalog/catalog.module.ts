import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { BrandsService } from './brands.service';
import {
  BrandsController,
  CategoriesController,
  ProductsController,
} from './catalog.controller';
import { CategoriesService } from './categories.service';
import { ProductImageUploadService } from './product-image-upload.service';
import { ProductsService } from './products.service';
import { Brand, BrandSchema } from './schemas/brand.schema';
import { Category, CategorySchema } from './schemas/category.schema';
import {
  ProductVariant,
  ProductVariantSchema,
} from './schemas/product-variant.schema';
import { Product, ProductSchema } from './schemas/product.schema';

/**
 * The catalog: categories, brands, products and their variants.
 *
 * One module rather than three, because the three are one domain — a product
 * cannot be created without resolving a brand and a category, and splitting
 * them would mean two modules importing each other. The controllers stay
 * separate so each route group carries its own permissions.
 *
 * Nothing here registers a guard: the Phase 3 pipeline is already global, so
 * every route below is authenticated, company-scoped and permission-checked by
 * virtue of existing. See `docs/tenancy.md`.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Category.name, schema: CategorySchema },
      { name: Brand.name, schema: BrandSchema },
      { name: Product.name, schema: ProductSchema },
      { name: ProductVariant.name, schema: ProductVariantSchema },
    ]),
  ],
  controllers: [CategoriesController, BrandsController, ProductsController],
  providers: [CategoriesService, BrandsService, ProductsService, ProductImageUploadService],
  // Exported for Phase 5: the inventory engine will resolve products and
  // variants through these rather than reaching into the collections itself.
  exports: [CategoriesService, BrandsService, ProductsService, MongooseModule],
})
export class CatalogModule {}
