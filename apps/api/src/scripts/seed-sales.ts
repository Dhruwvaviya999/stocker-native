/**
 * Fills one company's sales data with realistic sample records.
 *
 *   pnpm --filter @stocker/api seed:sales -- STEP
 *
 * Runs through the real services, so everything obeys the same validation, state
 * machine and tenant rules a request would — and the sales it fulfils move stock
 * through the inventory engine, so the seeded quantities and their ledger entries
 * are exactly what the API would have produced.
 *
 * NEEDS A TRANSACTION-CAPABLE MONGODB, like every fulfilment. See
 * "The invariant" in docs/sales.md.
 *
 * REFUSES TO RUN if the company already has customers or sales.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { AppException, formatPaise } from '@/common';
import { AppModule } from '@/app.module';
import type { CompanyContext } from '@/modules/authz/authz.types';
import {
  ProductVariant,
  type ProductVariantDocument,
} from '@/modules/catalog/schemas/product-variant.schema';
import { CompanyRole } from '@/modules/companies/enums/company-role.enum';
import {
  CompanyMembership,
  type CompanyMembershipDocument,
} from '@/modules/companies/schemas/company-membership.schema';
import { Company, type CompanyDocument } from '@/modules/companies/schemas/company.schema';
import { InventoryLocation } from '@/modules/inventory/enums/inventory-location.enum';
import { Inventory, type InventoryDocument } from '@/modules/inventory/schemas/inventory.schema';
import { TransactionService } from '@/modules/inventory/transaction.service';
import { CustomersService } from '@/modules/sales/customers.service';
import { SalesFulfillmentService } from '@/modules/sales/sales-fulfillment.service';
import { SalesService } from '@/modules/sales/sales.service';
import { Customer, type CustomerDocument } from '@/modules/sales/schemas/customer.schema';
import { Sale, type SaleDocument } from '@/modules/sales/schemas/sale.schema';
import { toAuthUser } from '@/modules/users/dto/auth-user.dto';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';
import { assertSafeScriptEnvironment } from './script-safety';

const CUSTOMERS = [
  {
    name: 'Rajesh Kumar',
    phone: '+91 98200 41122',
    email: 'rajesh.kumar@example.test',
    address: '12 Linking Road, Bandra West, Mumbai 400050',
  },
  {
    name: 'Priya Sharma',
    phone: '+91 98330 77410',
    email: 'priya.sharma@example.test',
  },
  {
    name: 'Imran Qureshi',
    phone: '+91 99870 22319',
    address: 'Shop 4, MG Road, Pune 411001',
  },
] as const;

/**
 * Deterministic, not random: re-seeding a cleared database gives the same sales,
 * so a screenshot or a bug report stays reproducible.
 *
 * One sale in every status, so the list screen's chips, the detail screen's
 * contextual actions and both stock workflows are all reachable without setup.
 * `walkIn` exercises the optional-customer path.
 */
const SALE_PLANS = [
  { customer: 0, variants: [0, 1], quantities: [2, 1], action: 'draft', walkIn: false },
  { customer: 1, variants: [2], quantities: [3], action: 'confirmed', walkIn: false },
  { customer: 2, variants: [0, 3], quantities: [1, 2], action: 'fulfilled', walkIn: false },
  { customer: 0, variants: [4], quantities: [1], action: 'returned', walkIn: false },
  { customer: 1, variants: [1], quantities: [1], action: 'cancelled', walkIn: false },
  { customer: 0, variants: [2], quantities: [1], action: 'fulfilled', walkIn: true },
] as const;

function parseArgs(argv: readonly string[]): string | null {
  // `pnpm run x -- a` forwards the separator itself, so drop a bare `--`.
  const args = argv
    .slice(2)
    .map((arg) => arg.trim())
    .filter((arg) => arg !== '' && arg !== '--');

  return args[0] ?? null;
}

async function main(): Promise<void> {
  const logger = new Logger('SeedSales');

  // BEFORE anything connects. A script that is going to refuse should not
  // first open a connection to the database it is refusing to touch.
  if (!assertSafeScriptEnvironment(logger, 'Seeding sales data')) {
    process.exit(1);
  }
  const code = parseArgs(process.argv);

  if (code === null) {
    logger.error(
      'Usage: pnpm --filter @stocker/api seed:sales -- <company-code>\n' +
        'Seed the catalog and inventory first:\n' +
        '  pnpm --filter @stocker/api seed:catalog -- <company-code>\n' +
        '  pnpm --filter @stocker/api seed:inventory -- <company-code>',
    );
    process.exit(1);
  }

  const app = await NestFactory.createApplicationContext(AppModule, {
    abortOnError: false,
    // 'log' included: these scripts report what they changed, and that report IS
    // the output. Without it they run silently.
    logger: ['log', 'warn', 'error'],
  });

  try {
    const companyModel = app.get<Model<CompanyDocument>>(getModelToken(Company.name));
    const membershipModel = app.get<Model<CompanyMembershipDocument>>(
      getModelToken(CompanyMembership.name),
    );
    const userModel = app.get<Model<UserDocument>>(getModelToken(User.name));
    const variantModel = app.get<Model<ProductVariantDocument>>(getModelToken(ProductVariant.name));
    const inventoryModel = app.get<Model<InventoryDocument>>(getModelToken(Inventory.name));
    const customerModel = app.get<Model<CustomerDocument>>(getModelToken(Customer.name));
    const saleModel = app.get<Model<SaleDocument>>(getModelToken(Sale.name));
    const transactions = app.get(TransactionService);
    const customers = app.get(CustomersService);
    const sales = app.get(SalesService);
    const fulfillment = app.get(SalesFulfillmentService);

    // Checked up front. Every fulfilment below would otherwise fail one at a
    // time with TRANSACTION_UNAVAILABLE, which reads like a bug in the seed
    // rather than a deployment that cannot do this.
    if (!transactions.isSupported()) {
      const capability = transactions.getCapability();
      logger.error(
        'This MongoDB deployment does not support transactions, so no sale can be fulfilled.\n' +
          `Detected: ${capability.topology}, MongoDB ${capability.serverVersion}.\n` +
          'A single-node replica set is enough. See apps/api/docs/inventory.md.',
      );
      process.exit(1);
    }

    const company = await companyModel.findOne({ code: code.trim().toUpperCase() }).exec();
    if (company === null) {
      logger.error(`No company with code "${code}".`);
      process.exit(1);
    }

    const [existingCustomers, existingSales] = await Promise.all([
      customerModel.countDocuments({ company: company._id }).exec(),
      saleModel.countDocuments({ company: company._id }).exec(),
    ]);

    if (existingCustomers > 0 || existingSales > 0) {
      logger.error(
        `"${company.name}" already has ${String(existingCustomers)} customer(s) and ` +
          `${String(existingSales)} sale(s). Refusing to seed over existing data — ` +
          'clear the customers and sales collections first.',
      );
      process.exit(1);
    }

    /**
     * Attributed to a real person: `createdBy` and a fulfilment's `by` are where
     * an audit starts, and a synthetic "system" user would make the seeded
     * history a dead end.
     */
    const adminMembership = await membershipModel
      .findOne({ company: company._id, role: CompanyRole.ADMIN, isActive: true })
      .sort({ createdAt: 1 })
      .exec();

    if (adminMembership === null) {
      logger.error(`"${company.name}" has no active ADMIN member to attribute records to.`);
      process.exit(1);
    }

    const actorDoc = await userModel.findById(adminMembership.user).exec();
    if (actorDoc === null) {
      logger.error('The company admin membership points at a user that no longer exists.');
      process.exit(1);
    }

    /**
     * Only variants that actually HAVE stock at the shop can be sold, so the
     * seed picks from stocked positions rather than the catalog. Seeding a sale
     * it cannot fulfil would be a seed that fails halfway.
     */
    const positions = await inventoryModel
      .find({ company: company._id, location: InventoryLocation.SHOP, quantity: { $gte: 5 } })
      .sort({ quantity: -1 })
      .limit(10)
      .exec();

    const variantIds = positions.map((position) => position.variant);
    const variants = await variantModel
      .find({ _id: { $in: variantIds }, company: company._id, isActive: true })
      .exec();

    if (variants.length < 5) {
      logger.error(
        `"${company.name}" has ${String(variants.length)} active variant(s) with at least 5 units ` +
          `at the Shop; 5 are needed.\n` +
          `Run: pnpm --filter @stocker/api seed:inventory -- ${company.code}`,
      );
      process.exit(1);
    }

    const context: CompanyContext = {
      id: company._id.toString(),
      code: company.code,
      name: company.name,
    };
    const actor = toAuthUser(actorDoc);

    logger.log(`Seeding sales for "${company.name}" (${company.code}) as ${adminMembership.username}`);

    const customerIds: string[] = [];
    for (const seed of CUSTOMERS) {
      const created = await customers.create(context, actor, {
        name: seed.name,
        phone: seed.phone,
        ...('email' in seed && seed.email !== undefined ? { email: seed.email } : {}),
        ...('address' in seed && seed.address !== undefined ? { address: seed.address } : {}),
      });
      customerIds.push(created._id.toString());
      logger.log(`  customer  ${created.name}`);
    }

    let fulfilled = 0;
    let returned = 0;

    for (const [index, plan] of SALE_PLANS.entries()) {
      const items = plan.variants.map((variantIndex, position) => {
        const variant = variants[variantIndex % variants.length]!;
        return {
          variant: variant._id.toString(),
          quantity: plan.quantities[position]!,
          // Derived from the variant's own selling price where it has one, so
          // the seeded totals are plausible rather than arbitrary.
          unitSellingPricePaise: variant.sellingPriceOverridePaise ?? 499900 + index * 10000,
        };
      });

      let sale = await sales.create(context, actor, {
        ...(plan.walkIn ? {} : { customer: customerIds[plan.customer]! }),
        items,
        notes: plan.walkIn ? 'Walk-in customer (development seed).' : 'Created by the seed.',
      });

      if (plan.action !== 'draft') {
        sale = await sales.confirm(context, actor, sale._id.toString());
      }

      if (plan.action === 'cancelled') {
        sale = await sales.cancel(context, actor, sale._id.toString());
      }

      if (plan.action === 'fulfilled' || plan.action === 'returned') {
        // Through the real service, so stock and ledger match exactly what a
        // fulfilment through the API would have produced.
        const outcome = await fulfillment.fulfil(context, actor, sale._id.toString(), {
          location: InventoryLocation.SHOP,
          // Derived, so re-running after a clear replays instead of
          // double-issuing — the same guarantee the refusal above gives.
          idempotencyKey: `seed-sale-ful-${context.id}-${String(index)}`,
        });
        sale = outcome.sale;
        fulfilled += 1;
      }

      if (plan.action === 'returned') {
        const outcome = await fulfillment.returnSale(context, actor, sale._id.toString(), {
          location: InventoryLocation.SHOP,
          idempotencyKey: `seed-sale-ret-${context.id}-${String(index)}`,
          notes: 'Customer changed their mind (development seed).',
        });
        sale = outcome.sale;
        returned += 1;
      }

      logger.log(
        `  ${sale.salesOrderNumber}  ${sale.status.padEnd(10)} ` +
          `${String(sale.items.length)} line(s)  ${formatPaise(sale.subtotalPaise)}` +
          `${plan.walkIn ? '  (walk-in)' : ''}`,
      );
    }

    logger.log(
      `Done: ${String(CUSTOMERS.length)} customers, ${String(SALE_PLANS.length)} sales, ` +
        `${String(fulfilled)} fulfilled, ${String(returned)} returned.`,
    );
  } catch (error: unknown) {
    if (error instanceof AppException) {
      logger.error(error.message);
      process.exit(1);
    }
    throw error;
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  new Logger('SeedSales').error(
    'Seeding failed',
    error instanceof Error ? error.stack : String(error),
  );
  process.exit(1);
});
