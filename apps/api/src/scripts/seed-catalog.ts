/**
 * Fills one company's catalog with realistic sample data.
 *
 *   pnpm --filter @stocker/api seed:catalog -- STEP
 *
 * Runs through the real services, so everything it creates obeys the same
 * validation, uniqueness and tenant rules a request would — a seed that wrote
 * straight to the collections could produce data the API itself would reject.
 *
 * REFUSES TO RUN if the company already has products. Development data is still
 * somebody's data, and silently adding to it (or worse, colliding with it) is
 * not something a seed script should decide on its own.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { AppException, formatPaise } from '@/common';
import { AppModule } from '@/app.module';
import type { CompanyContext } from '@/modules/authz/authz.types';
import { BrandsService } from '@/modules/catalog/brands.service';
import { CategoriesService } from '@/modules/catalog/categories.service';
import { ProductUnit } from '@/modules/catalog/enums/product-unit.enum';
import { SizeType } from '@/modules/catalog/enums/size-type.enum';
import { ProductsService } from '@/modules/catalog/products.service';
import { Product, type ProductDocument } from '@/modules/catalog/schemas/product.schema';
import { Company, type CompanyDocument } from '@/modules/companies/schemas/company.schema';
import { assertSafeScriptEnvironment } from './script-safety';

interface SeedVariant {
  /** Required for every variant; accessories use "FREE" (one size). */
  size: string;
  color: string;
  sizeType?: SizeType;
  barcode?: string;
  sellingPriceOverridePaise?: number;
}

interface SeedProduct {
  articleNo: string;
  articleName: string;
  description: string;
  category: string;
  brand: string;
  basePurchasePricePaise: number;
  baseSellingPricePaise: number;
  unit: ProductUnit;
  variants: SeedVariant[];
}

const CATEGORIES = ['Shoes', 'Sandals', 'Sneakers', 'Accessories'];
const BRANDS = ['Nike', 'Bata', 'Puma', 'House Brand'];

/**
 * Prices are integer paise throughout — the same representation the API uses.
 * Barcodes are in the GS1 prefix range for India and are made up.
 */
const PRODUCTS: SeedProduct[] = [
  {
    articleNo: 'AIR-1024',
    articleName: 'Nike Air Max 90',
    description: 'Classic cushioned runner with a visible air unit.',
    category: 'Sneakers',
    brand: 'Nike',
    basePurchasePricePaise: 320000,
    baseSellingPricePaise: 499900,
    unit: ProductUnit.PAIR,
    variants: [
      { size: '7', color: 'Black', barcode: '8901234500017' },
      { size: '8', color: 'Black', barcode: '8901234500024' },
      { size: '9', color: 'Black', barcode: '8901234500031' },
      { size: '8', color: 'White', barcode: '8901234500048' },
      { size: '9', color: 'White', barcode: '8901234500055', sellingPriceOverridePaise: 524900 },
      // Kids' run: the same printed size and colour as an adult variant above,
      // told apart only by sizeType.
      { size: '9', color: 'Black', sizeType: SizeType.SMALL, sellingPriceOverridePaise: 349900 },
      { size: '10', color: 'Black', sizeType: SizeType.SMALL, sellingPriceOverridePaise: 349900 },
    ],
  },
  {
    articleNo: 'BAT-2201',
    articleName: 'Bata Comfort Walk',
    description: 'Everyday leather formal with a padded insole.',
    category: 'Shoes',
    brand: 'Bata',
    basePurchasePricePaise: 95000,
    baseSellingPricePaise: 149900,
    unit: ProductUnit.PAIR,
    variants: [
      { size: '8', color: 'Brown', barcode: '8901234500062' },
      { size: '9', color: 'Brown', barcode: '8901234500079' },
      { size: '10', color: 'Black' },
    ],
  },
  {
    articleNo: 'PUM-5510',
    articleName: 'Puma Softride Slide',
    description: 'Moulded slide for post-training recovery.',
    category: 'Sandals',
    brand: 'Puma',
    basePurchasePricePaise: 60000,
    baseSellingPricePaise: 99900,
    unit: ProductUnit.PAIR,
    variants: [
      { size: '8', color: 'Navy' },
      { size: '9', color: 'Navy' },
      { size: '10', color: 'Grey' },
    ],
  },
  {
    articleNo: 'HB-SOCK-01',
    articleName: 'Cotton Ankle Socks',
    description: 'Three-pair pack, combed cotton.',
    category: 'Accessories',
    brand: 'House Brand',
    basePurchasePricePaise: 9000,
    baseSellingPricePaise: 19950,
    unit: ProductUnit.PACK,
    variants: [
      { size: 'FREE', color: 'White' },
      { size: 'FREE', color: 'Black' },
    ],
  },
  {
    articleNo: 'HB-POLISH-01',
    articleName: 'Shoe Polish Tin',
    description: 'Wax polish, 40g.',
    category: 'Accessories',
    brand: 'House Brand',
    basePurchasePricePaise: 4000,
    baseSellingPricePaise: 8900,
    unit: ProductUnit.PIECE,
    variants: [
      { size: 'FREE', color: 'Black' },
      { size: 'FREE', color: 'Neutral' },
    ],
  },
];

function parseArgs(argv: readonly string[]): string | null {
  // `pnpm run x -- a` forwards the separator itself, so drop a bare `--`.
  const args = argv
    .slice(2)
    .map((arg) => arg.trim())
    .filter((arg) => arg !== '' && arg !== '--');

  return args[0] ?? null;
}

async function main(): Promise<void> {
  const logger = new Logger('SeedCatalog');

  // BEFORE anything connects. A script that is going to refuse should not
  // first open a connection to the database it is refusing to touch.
  if (!assertSafeScriptEnvironment(logger, 'Seeding catalog data')) {
    process.exit(1);
  }
  const code = parseArgs(process.argv);

  if (code === null) {
    logger.error(
      'Usage: pnpm --filter @stocker/api seed:catalog -- <company-code>\n' +
        'Find the code in the app under Settings > Company, or in the companies collection.',
    );
    process.exit(1);
  }

  const app = await NestFactory.createApplicationContext(AppModule, {
    abortOnError: false,
    // 'log' included: these scripts report what they changed, and that
    // report IS the output. Without it they run silently and you cannot tell
    // a successful migration from a no-op.
    logger: ['log', 'warn', 'error'],
  });

  try {
    const companyModel = app.get<Model<CompanyDocument>>(getModelToken(Company.name));
    const productModel = app.get<Model<ProductDocument>>(getModelToken(Product.name));
    const categoriesService = app.get(CategoriesService);
    const brandsService = app.get(BrandsService);
    const productsService = app.get(ProductsService);

    const company = await companyModel.findOne({ code: code.trim().toUpperCase() }).exec();
    if (company === null) {
      logger.error(`No company with code "${code}".`);
      process.exit(1);
    }

    const existing = await productModel.countDocuments({ company: company._id }).exec();
    if (existing > 0) {
      logger.error(
        `"${company.name}" already has ${String(existing)} product(s). ` +
          'Refusing to seed over existing development data — clear the catalog first if that is what you want.',
      );
      process.exit(1);
    }

    /**
     * The services take a verified CompanyContext, never a bare id. Building one
     * here is legitimate: shell access already implies full authority, and going
     * through the services is what keeps the seeded data identical to what the
     * API would have produced.
     */
    const context: CompanyContext = {
      id: company._id.toString(),
      code: company.code,
      name: company.name,
    };

    /*
     * A SYSTEM actor, not a fabricated person.
     *
     * Nobody is authenticated here — the authority is shell access — so the
     * audit records this script produces say `actorType: SYSTEM` with no actor
     * id. Inventing a user to attribute a seed to would put a name in the trail
     * that never performed the action, which is the one thing an audit trail
     * must not do. See `AuditActor`.
     */
    const seedActor = null;

    logger.log(`Seeding the catalog for "${company.name}" (${company.code})`);

    const categoryIds = new Map<string, string>();
    for (const name of CATEGORIES) {
      const created = await categoriesService.create(context, seedActor, { name });
      categoryIds.set(name, created._id.toString());
    }
    logger.log(`  categories: ${CATEGORIES.join(', ')}`);

    const brandIds = new Map<string, string>();
    for (const name of BRANDS) {
      const created = await brandsService.create(context, seedActor, { name });
      brandIds.set(name, created._id.toString());
    }
    logger.log(`  brands: ${BRANDS.join(', ')}`);

    let variantTotal = 0;
    for (const seed of PRODUCTS) {
      const created = await productsService.create(context, seedActor, {
        articleNo: seed.articleNo,
        articleName: seed.articleName,
        description: seed.description,
        brand: brandIds.get(seed.brand) ?? '',
        category: categoryIds.get(seed.category) ?? '',
        basePurchasePricePaise: seed.basePurchasePricePaise,
        baseSellingPricePaise: seed.baseSellingPricePaise,
        unit: seed.unit,
        variants: seed.variants,
      });

      variantTotal += created.variants.length;
      logger.log(
        `  ${created.articleNo}  ${created.articleName}  ` +
          `${formatPaise(created.baseSellingPricePaise)}  ` +
          `${String(created.variants.length)} variant(s)`,
      );
    }

    logger.log(
      `Done: ${String(PRODUCTS.length)} products, ${String(variantTotal)} variants, ` +
        `${String(CATEGORIES.length)} categories, ${String(BRANDS.length)} brands.`,
    );
  } catch (error: unknown) {
    if (error instanceof AppException) {
      // A duplicate or a validation failure is a usage problem, not a crash.
      logger.error(error.message);
      process.exit(1);
    }
    throw error;
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  new Logger('SeedCatalog').error(
    'Seeding failed',
    error instanceof Error ? error.stack : String(error),
  );
  process.exit(1);
});
