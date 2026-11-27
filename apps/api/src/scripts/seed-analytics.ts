/**
 * Fills one company with enough trading history to exercise the reports.
 *
 *   pnpm --filter @stocker/api seed:analytics -- STEP
 *   pnpm --filter @stocker/api seed:analytics -- STEP large
 *
 * WHY THIS EXISTS SEPARATELY FROM `seed:sales`. That script creates a handful of
 * sales to demonstrate the lifecycle, and every one of them happens NOW. A
 * dashboard built on it shows a single bar: every trend has one bucket, every
 * comparison has an empty baseline, and nothing about the reporting layer is
 * actually being exercised. Reports need SHAPE — quiet days, busy days, returns
 * landing in a different week from their sale, deliveries arriving after the
 * orders that caused them.
 *
 * IT RUNS THROUGH THE REAL SERVICES, so everything obeys the same validation,
 * state machine and tenant rules a request would, and every stock movement is
 * one the inventory engine actually made.
 *
 * AND THEN IT BACKDATES. This is the one thing here that is not something the
 * API can do, and it is deliberate: the server assigns `fulfillment.at`,
 * `receivedAt` and every movement's `createdAt` from its own clock, precisely so
 * a device cannot reorder the ledger. A seed that needs a fortnight of history
 * has to rewrite those timestamps afterwards, in one place, consistently — the
 * sale, its stock event, and the ledger entries that event produced all move
 * together, or the reports and the ledger stop agreeing.
 *
 * That rewriting is why this file writes to collections directly. Nothing else
 * in the application does, and nothing else should.
 *
 * NEEDS A TRANSACTION-CAPABLE MONGODB, like every fulfilment.
 *
 * REFUSES TO RUN if the company already has sales. Development data is still
 * somebody's data.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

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
import {
  MovementReferenceType,
  MovementType,
} from '@/modules/inventory/enums/movement-type.enum';
import {
  InventoryMovement,
  type InventoryMovementDocument,
} from '@/modules/inventory/schemas/inventory-movement.schema';
import { InventoryWriteService } from '@/modules/inventory/inventory-write.service';
import { Inventory, type InventoryDocument } from '@/modules/inventory/schemas/inventory.schema';
import { PurchaseReceivingService } from '@/modules/purchasing/purchase-receiving.service';
import { PurchaseOrdersService } from '@/modules/purchasing/purchase-orders.service';
import {
  PurchaseReceipt,
  type PurchaseReceiptDocument,
} from '@/modules/purchasing/schemas/purchase-receipt.schema';
import { SuppliersService } from '@/modules/purchasing/suppliers.service';
import { CustomersService } from '@/modules/sales/customers.service';
import { SalesFulfillmentService } from '@/modules/sales/sales-fulfillment.service';
import { SalesService } from '@/modules/sales/sales.service';
import { Sale, type SaleDocument } from '@/modules/sales/schemas/sale.schema';
import { toAuthUser } from '@/modules/users/dto/auth-user.dto';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';
import { assertSafeScriptEnvironment } from './script-safety';

const MS_PER_DAY = 86_400_000;

interface Scale {
  label: string;
  /** How many days of history to generate. */
  days: number;
  customers: number;
  /** Sales attempted per day; the generator varies the actual count around it. */
  salesPerDay: number;
  purchaseOrders: number;
  /** Roughly one sale in this many is returned, a few days later. */
  returnEvery: number;
  adjustments: number;
  transfers: number;
}

const SCALES: Readonly<Record<string, Scale>> = {
  /** Enough for the dashboard to look alive. Runs in well under a minute. */
  small: {
    label: 'small',
    days: 45,
    customers: 12,
    salesPerDay: 3,
    purchaseOrders: 8,
    returnEvery: 11,
    adjustments: 6,
    transfers: 4,
  },
  /**
   * Hundreds of sales, hundreds of orders, thousands of movements — the volumes
   * a report has to stay responsive at. Takes several minutes.
   */
  large: {
    label: 'large',
    days: 180,
    customers: 250,
    salesPerDay: 4,
    purchaseOrders: 220,
    returnEvery: 9,
    adjustments: 60,
    transfers: 40,
  },
};

/**
 * A deterministic pseudo-random source.
 *
 * `Math.random` would make every run a different dataset, which is exactly wrong
 * for something whose purpose includes measuring query timings: two runs have to
 * be comparable, and a bug that only shows on one shape of data has to be
 * reproducible. Seeded, this generates the same history every time.
 */
function makeRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    // xorshift32 — small, fast, and good enough to sprinkle sales across days.
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
}

async function main(): Promise<void> {
  const logger = new Logger('SeedAnalytics');

  // BEFORE anything connects. A script that is going to refuse should not
  // first open a connection to the database it is refusing to touch.
  if (!assertSafeScriptEnvironment(logger, 'Seeding analytics data')) {
    process.exit(1);
  }
  const [code, scaleName = 'small'] = process.argv.slice(2);

  if (code === undefined || code === '') {
    logger.error('Usage: seed:analytics -- <company-code> [small|large]');
    process.exit(1);
  }

  const scale = SCALES[scaleName];
  if (scale === undefined) {
    logger.error(`Unknown scale "${scaleName}". Use one of: ${Object.keys(SCALES).join(', ')}`);
    process.exit(1);
  }

  const app = await NestFactory.createApplicationContext(AppModule, {
    abortOnError: false,
    logger: ['log', 'warn', 'error'],
  });

  try {
    const companyModel = app.get<Model<CompanyDocument>>(getModelToken(Company.name));
    const membershipModel = app.get<Model<CompanyMembershipDocument>>(
      getModelToken(CompanyMembership.name),
    );
    const userModel = app.get<Model<UserDocument>>(getModelToken(User.name));
    const variantModel = app.get<Model<ProductVariantDocument>>(
      getModelToken(ProductVariant.name),
    );
    const saleModel = app.get<Model<SaleDocument>>(getModelToken(Sale.name));
    const receiptModel = app.get<Model<PurchaseReceiptDocument>>(
      getModelToken(PurchaseReceipt.name),
    );
    const movementModel = app.get<Model<InventoryMovementDocument>>(
      getModelToken(InventoryMovement.name),
    );
    const inventoryModel = app.get<Model<InventoryDocument>>(getModelToken(Inventory.name));

    const customers = app.get(CustomersService);
    const sales = app.get(SalesService);
    const fulfilment = app.get(SalesFulfillmentService);
    const suppliers = app.get(SuppliersService);
    const orders = app.get(PurchaseOrdersService);
    const receiving = app.get(PurchaseReceivingService);
    const inventory = app.get(InventoryWriteService);

    const company = await companyModel.findOne({ code: code.trim().toUpperCase() }).exec();
    if (company === null) {
      logger.error(`No company with code "${code}".`);
      process.exit(1);
    }

    const companyId = company._id.toString();

    const existingSales = await saleModel.countDocuments({ company: company._id }).exec();
    if (existingSales > 0) {
      logger.warn(
        `"${company.name}" already has ${String(existingSales)} sale(s). Refusing to add more.`,
      );
      return;
    }

    const membership = await membershipModel
      .findOne({ company: company._id, role: CompanyRole.ADMIN, isActive: true })
      .exec();
    if (membership === null) {
      logger.error(`"${company.name}" has no active ADMIN to act as.`);
      process.exit(1);
    }

    const userDoc = await userModel.findById(membership.user).exec();
    if (userDoc === null) {
      logger.error('That administrator no longer exists.');
      process.exit(1);
    }

    const actor = toAuthUser(userDoc);
    const context: CompanyContext = {
      id: companyId,
      code: company.code,
      name: company.name,
      membership: { id: membership._id.toString(), role: membership.role },
    };

    const variants = await variantModel
      .find({ company: company._id, isActive: true })
      .select({ _id: 1 })
      .lean()
      .exec();

    if (variants.length === 0) {
      logger.error('No active variants. Run seed:catalog first.');
      process.exit(1);
    }

    const variantIds = variants.map((variant) => variant._id);
    const random = makeRandom(0x5eed_8888);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;

    logger.log(
      `Seeding ${scale.label} analytics history for "${company.name}" over ${String(scale.days)} days`,
    );

    /* ---------------------------------------------------------------- */
    /* Opening stock                                                    */
    /* ---------------------------------------------------------------- */

    /*
     * Enough of everything that nothing runs out mid-history. A seed whose sales
     * start failing halfway through produces a lopsided dataset and a confusing
     * error, so the opening position is deliberately generous.
     */
    const openingStock = Math.max(400, scale.days * scale.salesPerDay * 3);
    const start = new Date(Date.now() - scale.days * MS_PER_DAY);

    for (const variantId of variantIds) {
      for (const location of [InventoryLocation.SHOP, InventoryLocation.GODOWN]) {
        await inventory.receiveStock(context, actor, {
          variant: variantId.toString(),
          location,
          quantity: openingStock,
          idempotencyKey: `analytics-open-${variantId.toString()}-${location}`,
        });
      }
    }
    logger.log(`  opening stock: ${String(variantIds.length * 2)} positions`);

    /* ---------------------------------------------------------------- */
    /* Customers                                                        */
    /* ---------------------------------------------------------------- */

    const customerIds: Types.ObjectId[] = [];
    for (let index = 0; index < scale.customers; index += 1) {
      const created = await customers.create(context, actor, {
        name: `${FIRST_NAMES[index % FIRST_NAMES.length]!} ${LAST_NAMES[index % LAST_NAMES.length]!} ${String(index + 1)}`,
        phone: `+91 9${String(800000000 + index * 7919).slice(0, 9)}`,
      });
      customerIds.push(created._id);
    }
    logger.log(`  customers: ${String(customerIds.length)}`);

    /* ---------------------------------------------------------------- */
    /* Sales, spread across the period                                  */
    /* ---------------------------------------------------------------- */

    interface Backdate {
      saleId: Types.ObjectId;
      at: Date;
      returnAt?: Date;
    }

    const backdates: Backdate[] = [];
    let saleCount = 0;
    let returnCount = 0;

    for (let day = 0; day < scale.days; day += 1) {
      const dayStart = new Date(start.getTime() + day * MS_PER_DAY);
      // Weekends are quieter, which gives the trend a recognisable rhythm rather
      // than uniform noise.
      const isWeekend = dayStart.getUTCDay() === 0 || dayStart.getUTCDay() === 6;
      const target = Math.round(scale.salesPerDay * (isWeekend ? 0.4 : 1) * (0.5 + random()));

      for (let index = 0; index < target; index += 1) {
        // Trading hours, so an hourly chart of any single day has a shape.
        const at = new Date(dayStart.getTime() + (9 + Math.floor(random() * 10)) * 3_600_000);

        const lineCount = 1 + Math.floor(random() * 3);
        const items = [];
        const used = new Set<string>();
        for (let line = 0; line < lineCount; line += 1) {
          const variantId = pick(variantIds);
          if (used.has(variantId.toString())) continue;
          used.add(variantId.toString());
          items.push({
            variant: variantId.toString(),
            quantity: 1 + Math.floor(random() * 4),
            unitSellingPricePaise: 49900 + Math.floor(random() * 20) * 5000,
          });
        }

        // Roughly one sale in four is a walk-in, which is realistic for a shop
        // and makes the walk-in metrics non-trivial.
        const walkIn = random() < 0.25;
        const input: Parameters<typeof sales.create>[2] = { items };
        if (!walkIn) input.customer = pick(customerIds).toString();

        const sale = await sales.create(context, actor, input);
        await sales.confirm(context, actor, sale._id.toString());
        await fulfilment.fulfil(context, actor, sale._id.toString(), {
          location: random() < 0.7 ? InventoryLocation.SHOP : InventoryLocation.GODOWN,
          idempotencyKey: `analytics-fulfil-${sale._id.toString()}`,
        });

        saleCount += 1;

        const entry: Backdate = { saleId: sale._id, at };

        // Returns land a few days AFTER the sale, which is the whole point: it
        // puts the return in a different bucket from its sale and proves the two
        // are measured on their own dates.
        if (saleCount % scale.returnEvery === 0) {
          const returnAt = new Date(at.getTime() + (1 + Math.floor(random() * 5)) * MS_PER_DAY);
          if (returnAt.getTime() < Date.now()) {
            await fulfilment.returnSale(context, actor, sale._id.toString(), {
              location: InventoryLocation.GODOWN,
              idempotencyKey: `analytics-return-${sale._id.toString()}`,
            });
            entry.returnAt = returnAt;
            returnCount += 1;
          }
        }

        backdates.push(entry);
      }
    }
    logger.log(`  sales: ${String(saleCount)} (${String(returnCount)} returned)`);

    /* ---------------------------------------------------------------- */
    /* Purchases                                                        */
    /* ---------------------------------------------------------------- */

    const supplier = await suppliers.create(context, actor, { name: 'Analytics Wholesale' });
    const receiptBackdates: { receiptId: Types.ObjectId; at: Date }[] = [];

    for (let index = 0; index < scale.purchaseOrders; index += 1) {
      const orderedOn = new Date(
        start.getTime() + Math.floor(random() * scale.days) * MS_PER_DAY,
      );

      const lineCount = 1 + Math.floor(random() * 3);
      const items = [];
      const used = new Set<string>();
      for (let line = 0; line < lineCount; line += 1) {
        const variantId = pick(variantIds);
        if (used.has(variantId.toString())) continue;
        used.add(variantId.toString());
        items.push({
          variant: variantId.toString(),
          orderedQuantity: 10 + Math.floor(random() * 40),
          unitPurchasePricePaise: 20000 + Math.floor(random() * 20) * 1000,
        });
      }

      const order = await orders.create(context, actor, {
        supplier: supplier._id.toString(),
        items,
        orderDate: orderedOn.toISOString(),
      });
      await orders.submit(context, actor, order._id.toString());

      // Most orders arrive; a third arrive only in part, so the ordered and
      // received figures genuinely differ and the distinction is exercised.
      const partial = random() < 0.35;
      const lines = order.items.map((item) => ({
        purchaseOrderItem: item._id.toString(),
        quantity: partial
          ? Math.max(1, Math.floor(item.orderedQuantity / 2))
          : item.orderedQuantity,
      }));

      const receipt = await receiving.receive(context, actor, order._id.toString(), {
        location: InventoryLocation.GODOWN,
        lines,
        idempotencyKey: `analytics-receipt-${order._id.toString()}`,
      });

      // Deliveries arrive a few days after the order, never before it.
      const arrivedOn = new Date(
        Math.min(orderedOn.getTime() + (1 + Math.floor(random() * 6)) * MS_PER_DAY, Date.now()),
      );
      receiptBackdates.push({ receiptId: receipt.receipt._id, at: arrivedOn });
    }
    logger.log(`  purchase orders: ${String(scale.purchaseOrders)}`);

    /* ---------------------------------------------------------------- */
    /* Manual stock work                                                */
    /* ---------------------------------------------------------------- */

    for (let index = 0; index < scale.adjustments; index += 1) {
      const variantId = pick(variantIds);
      // An adjustment states a COUNTED TOTAL, so the current quantity has to be
      // read first and the target derived from it.
      const position = await inventoryModel
        .findOne({ company: company._id, variant: variantId, location: InventoryLocation.SHOP })
        .lean()
        .exec();
      const current = position?.quantity ?? 0;

      // Both directions, so the signed handling has something to prove.
      const delta = random() < 0.5 ? -Math.min(3, current) : 4;
      if (current + delta < 0) continue;

      await inventory.adjustStock(context, actor, {
        variant: variantId.toString(),
        location: InventoryLocation.SHOP,
        physicalQuantity: current + delta,
        reason: 'Cycle count',
        idempotencyKey: `analytics-adjust-${String(index)}`,
      });
    }

    for (let index = 0; index < scale.transfers; index += 1) {
      const variantId = pick(variantIds);
      await inventory.transferStock(context, actor, {
        variant: variantId.toString(),
        fromLocation: InventoryLocation.GODOWN,
        toLocation: InventoryLocation.SHOP,
        quantity: 5 + Math.floor(random() * 10),
        idempotencyKey: `analytics-transfer-${String(index)}`,
      });
    }
    logger.log(
      `  manual: ${String(scale.adjustments)} adjustment(s), ${String(scale.transfers)} transfer(s)`,
    );

    /* ---------------------------------------------------------------- */
    /* Backdating                                                       */
    /* ---------------------------------------------------------------- */

    /*
     * The one place this script writes collections directly.
     *
     * A sale's stock event and the ledger entries it produced MOVE TOGETHER. If
     * `fulfillment.at` moved and the movements did not, the sales report and the
     * movement report would describe different weeks — and the ledger is the
     * thing that is supposed to explain the reports.
     */
    logger.log('  backdating timestamps so the history has shape...');

    for (const entry of backdates) {
      const set: Record<string, Date> = {
        orderDate: entry.at,
        createdAt: entry.at,
        confirmedAt: entry.at,
        'fulfillment.at': entry.at,
      };
      if (entry.returnAt !== undefined) set['returnRecord.at'] = entry.returnAt;

      await saleModel.updateOne({ _id: entry.saleId }, { $set: set }, { timestamps: false }).exec();

      await movementModel
        .updateMany(
          {
            referenceType: MovementReferenceType.SALE,
            referenceId: entry.saleId,
            type: MovementType.SALE,
          },
          { $set: { createdAt: entry.at } },
          { timestamps: false },
        )
        .exec();

      if (entry.returnAt !== undefined) {
        await movementModel
          .updateMany(
            {
              referenceType: MovementReferenceType.SALE,
              referenceId: entry.saleId,
              type: MovementType.SALES_RETURN,
            },
            { $set: { createdAt: entry.returnAt } },
            { timestamps: false },
          )
          .exec();
      }
    }

    for (const entry of receiptBackdates) {
      const receipt = await receiptModel.findById(entry.receiptId).lean().exec();
      if (receipt === null) continue;

      await receiptModel
        .updateOne(
          { _id: entry.receiptId },
          { $set: { receivedAt: entry.at, createdAt: entry.at } },
          { timestamps: false },
        )
        .exec();

      await movementModel
        .updateMany(
          { _id: { $in: receipt.lines.map((line) => line.movement) } },
          { $set: { createdAt: entry.at } },
          { timestamps: false },
        )
        .exec();
    }

    /* ---------------------------------------------------------------- */

    const totals = await saleModel
      .aggregate<{ orders: number; subtotalPaise: number }>([
        { $match: { company: company._id, 'fulfillment.at': { $exists: true } } },
        { $group: { _id: null, orders: { $sum: 1 }, subtotalPaise: { $sum: '$subtotalPaise' } } },
      ])
      .exec();

    const summary = totals[0] ?? { orders: 0, subtotalPaise: 0 };
    const movements = await movementModel.countDocuments({ company: company._id }).exec();

    logger.log(
      `Done: ${String(summary.orders)} fulfilled sale(s) worth ${formatPaise(summary.subtotalPaise)}, ` +
        `${String(movements)} ledger entries across ${String(scale.days)} days.`,
    );
  } catch (error: unknown) {
    if (error instanceof AppException) {
      logger.error(`Refused: ${error.message}`);
      process.exit(1);
    }
    throw error;
  } finally {
    await app.close();
  }
}

const FIRST_NAMES = [
  'Rajesh',
  'Priya',
  'Imran',
  'Anita',
  'Vikram',
  'Meera',
  'Sanjay',
  'Kavita',
  'Arjun',
  'Deepa',
] as const;

const LAST_NAMES = [
  'Kumar',
  'Sharma',
  'Qureshi',
  'Desai',
  'Patel',
  'Iyer',
  'Nair',
  'Reddy',
  'Joshi',
  'Menon',
] as const;

main().catch((error: unknown) => {
  new Logger('SeedAnalytics').error(
    'Analytics seed failed',
    error instanceof Error ? error.stack : String(error),
  );
  process.exit(1);
});
