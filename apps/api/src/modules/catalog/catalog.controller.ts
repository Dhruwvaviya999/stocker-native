import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import { RateLimit, type PaginatedResult } from '@/common';
import { CurrentUser } from '@/modules/auth/decorators/current-user.decorator';
import type { CompanyContext } from '@/modules/authz/authz.types';
import { CurrentCompany } from '@/modules/authz/decorators/current-company.decorator';
import { RequirePermissions } from '@/modules/authz/decorators/require-permissions.decorator';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';

import { BrandsService } from './brands.service';
import { CategoriesService } from './categories.service';
import {
  BarcodeParamDto,
  CatalogTaxonomyQueryDto,
  CreateBrandDto,
  CreateCategoryDto,
  CreateProductDto,
  CreateVariantDto,
  ProductQueryDto,
  SetStatusDto,
  UpdateBrandDto,
  UpdateCategoryDto,
  UpdateProductDto,
  UpdateVariantDto,
} from './dto/catalog-request.dto';
import {
  toBrandView,
  toCategoryView,
  type BarcodeLookupView,
  type BrandView,
  type CategoryView,
  type ImageUploadTicketView,
  type ProductDetailView,
  type ProductListItemView,
} from './dto/catalog-response.dto';
import { ProductImageUploadService } from './product-image-upload.service';
import { ProductsService } from './products.service';

/**
 * Catalog routes, served under the `api/v1` prefix.
 *
 * COMPANY SCOPE comes from the `X-Company-Id` header, which is the default
 * source for CompanyContextGuard — there is no company in these paths. The
 * guard verifies the caller's membership before any handler here runs, so every
 * method receives a `CompanyContext` already proven to belong to them, and none
 * of them accepts a company id as an argument.
 *
 * DELETE MEANS DEACTIVATE throughout. A catalog record that has ever been sold
 * or counted must keep resolving for the records that point at it, so nothing
 * here removes a row. `DELETE /:id` and `PATCH /:id/status { isActive: false }`
 * do the same thing; the first exists because clients expect the verb, the
 * second because reactivating needs a way to say so. See `docs/catalog.md`.
 */
@Controller('categories')
export class CategoriesController {
  constructor(private readonly categoriesService: CategoriesService) {}

  @RequirePermissions('category:create')
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateCategoryDto,
  ): Promise<CategoryView> {
    return toCategoryView(await this.categoriesService.create(company, user, dto));
  }

  @RequirePermissions('category:read')
  @Get()
  async list(
    @CurrentCompany() company: CompanyContext,
    @Query() query: CatalogTaxonomyQueryDto,
  ): Promise<PaginatedResult<CategoryView>> {
    const page = await this.categoriesService.list(company, query);
    return { items: page.items.map(toCategoryView), meta: page.meta };
  }

  @RequirePermissions('category:read')
  @Get(':id')
  async get(
    @CurrentCompany() company: CompanyContext,
    @Param('id') id: string,
  ): Promise<CategoryView> {
    return toCategoryView(await this.categoriesService.findByIdOrThrow(company, id));
  }

  @RequirePermissions('category:update')
  @Patch(':id')
  async update(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateCategoryDto,
  ): Promise<CategoryView> {
    return toCategoryView(await this.categoriesService.update(company, user, id, dto));
  }

  @RequirePermissions('category:update')
  @Patch(':id/status')
  async setStatus(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: SetStatusDto,
  ): Promise<CategoryView> {
    return toCategoryView(await this.categoriesService.setStatus(company, user, id, dto.isActive));
  }

  /** Deactivates. Nothing is removed — see the class comment. */
  @RequirePermissions('category:delete')
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async deactivate(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ): Promise<CategoryView> {
    return toCategoryView(await this.categoriesService.setStatus(company, user, id, false));
  }
}

@Controller('brands')
export class BrandsController {
  constructor(private readonly brandsService: BrandsService) {}

  @RequirePermissions('brand:create')
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateBrandDto,
  ): Promise<BrandView> {
    return toBrandView(await this.brandsService.create(company, user, dto));
  }

  @RequirePermissions('brand:read')
  @Get()
  async list(
    @CurrentCompany() company: CompanyContext,
    @Query() query: CatalogTaxonomyQueryDto,
  ): Promise<PaginatedResult<BrandView>> {
    const page = await this.brandsService.list(company, query);
    return { items: page.items.map(toBrandView), meta: page.meta };
  }

  @RequirePermissions('brand:read')
  @Get(':id')
  async get(
    @CurrentCompany() company: CompanyContext,
    @Param('id') id: string,
  ): Promise<BrandView> {
    return toBrandView(await this.brandsService.findByIdOrThrow(company, id));
  }

  @RequirePermissions('brand:update')
  @Patch(':id')
  async update(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateBrandDto,
  ): Promise<BrandView> {
    return toBrandView(await this.brandsService.update(company, user, id, dto));
  }

  @RequirePermissions('brand:update')
  @Patch(':id/status')
  async setStatus(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: SetStatusDto,
  ): Promise<BrandView> {
    return toBrandView(await this.brandsService.setStatus(company, user, id, dto.isActive));
  }

  /** Deactivates. Nothing is removed — see the CategoriesController comment. */
  @RequirePermissions('brand:delete')
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async deactivate(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ): Promise<BrandView> {
    return toBrandView(await this.brandsService.setStatus(company, user, id, false));
  }
}

@Controller('products')
export class ProductsController {
  constructor(
    private readonly productsService: ProductsService,
    private readonly imageUploads: ProductImageUploadService,
  ) {}

  @RequirePermissions('product:create')
  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateProductDto,
  ): Promise<ProductDetailView> {
    return this.productsService.create(company, user, dto);
  }

  @RequirePermissions('product:read')
  @Get()
  list(
    @CurrentCompany() company: CompanyContext,
    @Query() query: ProductQueryDto,
  ): Promise<PaginatedResult<ProductListItemView>> {
    return this.productsService.list(company, query);
  }

  /**
   * A signed ticket for uploading ONE product photo straight to image storage.
   * The bytes never pass through this API; the client then saves the photo's
   * URL, with the ticket's `storageKey`, through the ordinary create/update.
   *
   * `product:update`, held by exactly the roles that create products too.
   * Rate limited because each ticket spends storage quota. 503
   * IMAGE_UPLOAD_NOT_CONFIGURED when `CLOUDINARY_URL` is unset.
   */
  @RateLimit('imageUpload')
  @RequirePermissions('product:update')
  @Post('image-uploads')
  @HttpCode(HttpStatus.CREATED)
  createImageUpload(@CurrentCompany() company: CompanyContext): ImageUploadTicketView {
    return this.imageUploads.createTicket(company);
  }

  /**
   * Resolves a scanned barcode to one variant and its product (Phase 9).
   *
   * DECLARED BEFORE `:id`, following the same rule as the inventory
   * controller's literal segments. Two path segments cannot in fact be matched
   * by the single-segment `:id` pattern, so this particular route is safe
   * wherever it sits — but the ordering is the convention, and the next
   * literal route added here may well be one segment.
   *
   * `product:read` and nothing new. Reading the catalog by barcode is reading
   * the catalog; a `scanner:*` permission would be a second name for an
   * authority that already has one, and every role that can open the product
   * list would have to be granted it to keep working.
   *
   * The parameter is taken as a DTO rather than a string so the global
   * ValidationPipe applies — see {@link BarcodeParamDto}.
   */
  /*
   * Rate limited, unlike the rest of the catalog. A barcode is a GUESSABLE
   * identifier — thirteen digits with a known structure — so this is the one
   * read in the application where walking the key space is a realistic way to
   * enumerate a competitor's catalog. Two hundred a minute is roughly three
   * times the fastest a person can scan.
   */
  @RateLimit('barcode')
  @RequirePermissions('product:read')
  @Get('barcode/:barcode')
  findByBarcode(
    @CurrentCompany() company: CompanyContext,
    @Param() params: BarcodeParamDto,
  ): Promise<BarcodeLookupView> {
    return this.productsService.findByBarcode(company, params.barcode);
  }

  @RequirePermissions('product:read')
  @Get(':id')
  get(
    @CurrentCompany() company: CompanyContext,
    @Param('id') id: string,
  ): Promise<ProductDetailView> {
    return this.productsService.findDetail(company, id);
  }

  @RequirePermissions('product:update')
  @Patch(':id')
  update(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateProductDto,
  ): Promise<ProductDetailView> {
    return this.productsService.update(company, user, id, dto);
  }

  @RequirePermissions('product:update')
  @Patch(':id/status')
  setStatus(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: SetStatusDto,
  ): Promise<ProductDetailView> {
    return this.productsService.setStatus(company, user, id, dto.isActive);
  }

  /** Deactivates. A sold product must keep resolving — see the class comment. */
  @RequirePermissions('product:delete')
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  deactivate(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ): Promise<ProductDetailView> {
    return this.productsService.setStatus(company, user, id, false);
  }

  /* --- Variants ------------------------------------------------------------
   * Nested under their product because a variant has no meaning without one,
   * and because the nesting is what scopes the lookup: a variant id from
   * another product simply is not found here.
   */

  @RequirePermissions('product:update')
  @Post(':id/variants')
  @HttpCode(HttpStatus.CREATED)
  addVariant(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: CreateVariantDto,
  ): Promise<ProductDetailView> {
    return this.productsService.addVariant(company, user, id, dto);
  }

  @RequirePermissions('product:update')
  @Patch(':id/variants/:variantId')
  updateVariant(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('variantId') variantId: string,
    @Body() dto: UpdateVariantDto,
  ): Promise<ProductDetailView> {
    return this.productsService.updateVariant(company, user, id, variantId, dto);
  }

  @RequirePermissions('product:update')
  @Patch(':id/variants/:variantId/status')
  setVariantStatus(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('variantId') variantId: string,
    @Body() dto: SetStatusDto,
  ): Promise<ProductDetailView> {
    return this.productsService.setVariantStatus(company, user, id, variantId, dto.isActive);
  }

  /** Deactivates the variant. Its id is what Phase 5 will reference. */
  @RequirePermissions('product:delete')
  @Delete(':id/variants/:variantId')
  @HttpCode(HttpStatus.OK)
  deactivateVariant(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('variantId') variantId: string,
  ): Promise<ProductDetailView> {
    return this.productsService.setVariantStatus(company, user, id, variantId, false);
  }
}
