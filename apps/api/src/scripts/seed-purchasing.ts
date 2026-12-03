/**
 * Fills one company's purchasing data with realistic sample records.
 *
 *   pnpm --filter @stocker/api seed:purchasing -- STEP
 *
 * Runs through the real services, so everything it creates obeys the same
 * validation, state machine and tenant rules a request would — and the receipts
 * it records move stock through the inventory engine, so the seeded quantities
 * and their ledger entries are exactly what the API would have produced.
 *
 * NEEDS A TRANSACTION-CAPABLE MONGODB, like every receive. See "Transaction
 * unavailability" in docs/purchasing.md.
 *
 * REFUSES TO RUN if the company already has suppliers or purchase orders.
 * Development data is still somebody's data.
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
import { TransactionService } from '@/modules/inventory/transaction.service';
import { PurchaseOrdersService } from '@/modules/purchasing/purchase-orders.service';
import { PurchaseReceivingService } from '@/modules/purchasing/purchase-receiving.service';
import {
  PurchaseOrder,
  type PurchaseOrderDocument,
} from '@/modules/purchasing/schemas/purchase-order.schema';
import { Supplier, type SupplierDocument } from '@/modules/purchasing/schemas/supplier.schema';
import { SuppliersService } from '@/modules/purchasing/suppliers.service';
import { toAuthUser } from '@/modules/users/dto/auth-user.dto';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';
import { assertSafeScriptEnvironment } from './script-safety';

const SUPPLIERS = [
  {
    name: 'ABC Footwear Distributors',
    contactPerson: 'Ravi Menon',
    phone: '+91 22 2456 7890',
    email: 'orders@abcfootwear.example',
    address: '14 Mill Road, Kurla West, Mumbai 400070',
    contacts: [
      { name: 'Priya Nair', phone: '+91 98200 11223', designation: 'Accounts' },
    ],
  },
  {
    name: 'Kolhapur Leather Works',
    contactPerson: 'Sunita Patil',
    phone: '+91 231 265 4321',
    email: 'sales@kolhapurleather.example',
    address: 'Plot 7, MIDC, Kolhapur 416234',
    contacts: [],
  },
  {
    name: 'Northline Sports Imports',
    contactPerson: 'Imran Sheikh',
    phone: '+91 11 4567 8900',
    email: 'purchase@northline.example',
    contacts: [
      { name: 'Deepa Rao', email: 'deepa@northline.example', designation: 'Logistics' },
    ],
  },
] as const;

/**
 * Deterministic, not random: re-seeding a cleared database gives the same
 * orders, so a screenshot or a bug report stays reproducible.
 *
 * The spread is chosen to exercise the UI rather than to look tidy — one order
 * in every status, so the list screen's chips, the detail screen's contextual
 * actions and the receiving flow are all reachable without any setup.
 */
const ORDER_PLANS = [
  { supplier: 0, variants: [0, 1, 2], quantities: [100, 60, 40], action: 'draft' },
  { supplier: 0, variants: [0, 1], quantities: [50, 25], action: 'ordered' },
  { supplier: 1, variants: [2, 3], quantities: [80, 30], action: 'partial' },
  { supplier: 1, variants: [4], quantities: [20], action: 'received' },
  { supplier: 2, variants: [0, 3], quantities: [10, 10], action: 'cancelled' },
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
  const logger = new Logger('SeedPurchasing');

  // BEFORE anything connects. A script that is going to refuse should not
  // first open a connection to the database it is refusing to touch.
  if (!assertSafeScriptEnvironment(logger, 'Seeding purchasing data')) {
    process.exit(1);
  }
  const code = parseArgs(process.argv);

  if (code === null) {
    logger.error(
      'Usage: pnpm --filter @stocker/api seed:purchasing -- <company-code>\n' +
        'Seed the catalog first: pnpm --filter @stocker/api seed:catalog -- <company-code>',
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
    const supplierModel = app.get<Model<SupplierDocument>>(getModelToken(Supplier.name));
    const orderModel = app.get<Model<PurchaseOrderDocument>>(getModelToken(PurchaseOrder.name));
    const transactions = app.get(TransactionService);
    const suppliers = app.get(SuppliersService);
    const orders = app.get(PurchaseOrdersService);
    const receiving = app.get(PurchaseReceivingService);

    // Checked up front. Every receive below would otherwise fail one at a time
    // with TRANSACTION_UNAVAILABLE, which reads like a bug in the seed rather
    // than a deployment that cannot do this.
    if (!transactions.isSupported()) {
      const capability = transactions.getCapability();
      logger.error(
        'This MongoDB deployment does not support transactions, so no goods can be received.\n' +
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

    const [existingSuppliers, existingOrders] = await Promise.all([
      supplierModel.countDocuments({ company: company._id }).exec(),
      orderModel.countDocuments({ company: company._id }).exec(),
    ]);

    if (existingSuppliers > 0 || existingOrders > 0) {
      logger.error(
        `"${company.name}" already has ${String(existingSuppliers)} supplier(s) and ` +
          `${String(existingOrders)} purchase order(s). Refusing to seed over existing data — ` +
          'clear the suppliers, purchase_orders and purchase_receipts collections first.',
      );
      process.exit(1);
    }

    /**
     * Attributed to a real person: `createdBy` and `receivedBy` are where an
     * audit starts, and a synthetic "system" user would make the seeded history
     * a dead end.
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

    const variants = await variantModel
      .find({ company: company._id, isActive: true })
      .sort({ sku: 1 })
      .limit(10)
      .exec();

    if (variants.length < 5) {
      logger.error(
        `"${company.name}" has ${String(variants.length)} active variant(s); at least 5 are needed. ` +
          `Run: pnpm --filter @stocker/api seed:catalog -- ${company.code}`,
      );
      process.exit(1);
    }

    const context: CompanyContext = {
      id: company._id.toString(),
      code: company.code,
      name: company.name,
    };
    const actor = toAuthUser(actorDoc);

    logger.log(`Seeding purchasing for "${company.name}" (${company.code}) as ${adminMembership.username}`);

    const supplierIds: string[] = [];
    for (const seed of SUPPLIERS) {
      const created = await suppliers.create(context, actor, {
        name: seed.name,
        contactPerson: seed.contactPerson,
        phone: seed.phone,
        ...(seed.email === undefined ? {} : { email: seed.email }),
        ...('address' in seed && seed.address !== undefined ? { address: seed.address } : {}),
        contacts: [...seed.contacts],
      });
      supplierIds.push(created._id.toString());
      logger.log(`  supplier  ${created.name}`);
    }

    let receiptCount = 0;

    for (const [index, plan] of ORDER_PLANS.entries()) {
      const items = plan.variants.map((variantIndex, position) => {
        const variant = variants[variantIndex % variants.length]!;
        return {
          variant: variant._id.toString(),
          orderedQuantity: plan.quantities[position]!,
          // Derived from the variant's own purchase price where it has one, so
          // the seeded totals are plausible rather than arbitrary.
          unitPurchasePricePaise: variant.purchasePriceOverridePaise ?? 250000 + index * 15000,
        };
      });

      const draft = await orders.create(context, actor, {
        supplier: supplierIds[plan.supplier]!,
        items,
        supplierReference: `SUP-REF-${String(index + 1).padStart(4, '0')}`,
        notes: 'Created by the development seed.',
      });

      let current = draft;

      if (plan.action !== 'draft') {
        current = await orders.submit(context, actor, draft._id.toString());
      }

      if (plan.action === 'cancelled') {
        current = await orders.cancel(context, actor, draft._id.toString());
      }

      if (plan.action === 'partial' || plan.action === 'received') {
        // Through the real service, so the stock and the ledger match exactly
        // what a delivery through the API would have produced.
        const lines = current.items.map((item) => ({
          purchaseOrderItem: item._id.toString(),
          quantity:
            plan.action === 'received'
              ? item.orderedQuantity
              : Math.max(1, Math.floor(item.orderedQuantity / 2)),
        }));

        const outcome = await receiving.receive(context, actor, draft._id.toString(), {
          location: InventoryLocation.GODOWN,
          lines,
          // Derived, so re-running after a clear replays instead of
          // double-receiving — the same guarantee the refusal above gives, one
          // layer down.
          idempotencyKey: `seed-rcv-${context.id}-${String(index)}`,
          notes: 'Opening delivery (development seed).',
        });

        current = outcome.order;
        receiptCount += 1;
      }

      const total = formatPaise(current.subtotalPaise);
      logger.log(
        `  ${current.purchaseOrderNumber}  ${current.status.padEnd(19)} ` +
          `${String(current.items.length)} line(s)  ${total}`,
      );
    }

    logger.log(
      `Done: ${String(SUPPLIERS.length)} suppliers, ${String(ORDER_PLANS.length)} purchase orders, ` +
        `${String(receiptCount)} receipt(s).`,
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
  new Logger('SeedPurchasing').error(
    'Seeding failed',
    error instanceof Error ? error.stack : String(error),
  );
  process.exit(1);
});
