/**
 * Puts opening stock on one company's existing variants.
 *
 *   pnpm --filter @stocker/api seed:inventory -- STEP
 *
 * Runs through InventoryWriteService, so the seeded rows AND their ledger
 * entries are exactly what the API would have produced. A seed that wrote the
 * collections directly could leave stock with no movement explaining it — the
 * one state the engine is built to make impossible.
 *
 * NEEDS A TRANSACTION-CAPABLE MONGODB, like every other stock mutation. See
 * "Transaction requirements" in docs/inventory.md.
 *
 * REFUSES TO RUN if the company already has inventory. Development data is
 * still somebody's data, and adding stock on top of a count someone is working
 * against is not a decision a seed script should make.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { AppException } from '@/common';
import { AppModule } from '@/app.module';
import type { CompanyContext } from '@/modules/authz/authz.types';
import {
  ProductVariant,
  type ProductVariantDocument,
} from '@/modules/catalog/schemas/product-variant.schema';
import { Product, type ProductDocument } from '@/modules/catalog/schemas/product.schema';
import { Company, type CompanyDocument } from '@/modules/companies/schemas/company.schema';
import { CompanyRole } from '@/modules/companies/enums/company-role.enum';
import {
  CompanyMembership,
  type CompanyMembershipDocument,
} from '@/modules/companies/schemas/company-membership.schema';
import { InventoryLocation } from '@/modules/inventory/enums/inventory-location.enum';
import { InventoryWriteService } from '@/modules/inventory/inventory-write.service';
import { TransactionService } from '@/modules/inventory/transaction.service';
import { Inventory, type InventoryDocument } from '@/modules/inventory/schemas/inventory.schema';
import { toAuthUser } from '@/modules/users/dto/auth-user.dto';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';
import { assertSafeScriptEnvironment } from './script-safety';

/**
 * Deterministic, not random: re-seeding a cleared database gives the same
 * numbers, so a screenshot or a bug report stays reproducible. `Math.random()`
 * would make "23 at the Shop" mean something different every run.
 *
 * The pattern is chosen to exercise the UI rather than to look tidy — a couple
 * of variants land on zero at one location so the out-of-stock state and the
 * insufficient-stock refusal are both reachable without any setup.
 */
const SHOP_PATTERN = [24, 12, 6, 0, 18, 3, 9, 0, 15, 30];
const GODOWN_PATTERN = [60, 0, 40, 25, 0, 12, 80, 20, 5, 50];

function parseArgs(argv: readonly string[]): string | null {
  // `pnpm run x -- a` forwards the separator itself, so drop a bare `--`.
  const args = argv
    .slice(2)
    .map((arg) => arg.trim())
    .filter((arg) => arg !== '' && arg !== '--');

  return args[0] ?? null;
}

async function main(): Promise<void> {
  const logger = new Logger('SeedInventory');

  // BEFORE anything connects. A script that is going to refuse should not
  // first open a connection to the database it is refusing to touch.
  if (!assertSafeScriptEnvironment(logger, 'Seeding inventory data')) {
    process.exit(1);
  }
  const code = parseArgs(process.argv);

  if (code === null) {
    logger.error(
      'Usage: pnpm --filter @stocker/api seed:inventory -- <company-code>\n' +
        'Seed the catalog first: pnpm --filter @stocker/api seed:catalog -- <company-code>',
    );
    process.exit(1);
  }

  const app = await NestFactory.createApplicationContext(AppModule, {
    abortOnError: false,
    // 'log' included: these scripts report what they changed, and that
    // report IS the output. Without it they run silently and you cannot tell
    // a successful seed from a no-op.
    logger: ['log', 'warn', 'error'],
  });

  try {
    const companyModel = app.get<Model<CompanyDocument>>(getModelToken(Company.name));
    const membershipModel = app.get<Model<CompanyMembershipDocument>>(
      getModelToken(CompanyMembership.name),
    );
    const userModel = app.get<Model<UserDocument>>(getModelToken(User.name));
    const productModel = app.get<Model<ProductDocument>>(getModelToken(Product.name));
    const variantModel = app.get<Model<ProductVariantDocument>>(
      getModelToken(ProductVariant.name),
    );
    const inventoryModel = app.get<Model<InventoryDocument>>(getModelToken(Inventory.name));
    const transactions = app.get(TransactionService);
    const writes = app.get(InventoryWriteService);

    // Checked up front, with the reason spelled out. Every movement below would
    // otherwise fail one at a time with TRANSACTION_UNAVAILABLE, which reads
    // like a bug in the seed rather than a deployment that cannot do this.
    if (!transactions.isSupported()) {
      const capability = transactions.getCapability();
      logger.error(
        'This MongoDB deployment does not support transactions, so no stock can be booked in.\n' +
          `Detected: ${capability.topology}, MongoDB ${capability.serverVersion}.\n` +
          'A single-node replica set is enough. See "Transaction requirements" in apps/api/docs/inventory.md.',
      );
      process.exit(1);
    }

    const company = await companyModel.findOne({ code: code.trim().toUpperCase() }).exec();
    if (company === null) {
      logger.error(`No company with code "${code}".`);
      process.exit(1);
    }

    const existing = await inventoryModel.countDocuments({ company: company._id }).exec();
    if (existing > 0) {
      logger.error(
        `"${company.name}" already has ${String(existing)} inventory row(s). ` +
          'Refusing to seed on top of an existing count — clear the inventory and ' +
          'inventory_movements collections first if that is what you want.',
      );
      process.exit(1);
    }

    /**
     * Movements are attributed to a real person, because `performedBy` is the
     * field an audit starts from and a synthetic "system" user would make the
     * seeded history a dead end. An ADMIN of this company is the closest
     * truthful answer to "who booked this in".
     */
    const adminMembership = await membershipModel
      .findOne({ company: company._id, role: CompanyRole.ADMIN, isActive: true })
      .sort({ createdAt: 1 })
      .exec();

    if (adminMembership === null) {
      logger.error(`"${company.name}" has no active ADMIN member to attribute movements to.`);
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
      .exec();

    if (variants.length === 0) {
      logger.error(
        `"${company.name}" has no active variants. ` +
          `Run: pnpm --filter @stocker/api seed:catalog -- ${company.code}`,
      );
      process.exit(1);
    }

    // Article numbers for the log, so the output names things a person
    // recognises instead of listing SKUs against object ids.
    const products = await productModel.find({ company: company._id }).exec();
    const articleNames = new Map(
      products.map((product) => [product._id.toString(), product.articleName]),
    );

    const context: CompanyContext = {
      id: company._id.toString(),
      code: company.code,
      name: company.name,
    };
    const actor = toAuthUser(actorDoc);

    logger.log(
      `Seeding inventory for "${company.name}" (${company.code}) — ` +
        `${String(variants.length)} variant(s), attributed to ${actor.email}`,
    );

    let rows = 0;
    let movements = 0;
    let units = 0;

    for (const [index, variant] of variants.entries()) {
      const planned: [InventoryLocation, number][] = [
        [InventoryLocation.SHOP, SHOP_PATTERN[index % SHOP_PATTERN.length] ?? 0],
        [InventoryLocation.GODOWN, GODOWN_PATTERN[index % GODOWN_PATTERN.length] ?? 0],
      ];

      const booked: string[] = [];

      for (const [location, quantity] of planned) {
        // Zero is skipped rather than booked in: `receiveStock` requires a
        // positive quantity, and "no stock here" is correctly represented by the
        // absence of a row, not by a row holding nothing.
        if (quantity === 0) continue;

        const result = await writes.receiveStock(context, actor, {
          variant: variant._id.toString(),
          location,
          quantity,
          reason: 'Opening stock (development seed)',
          // Derived from the company and variant, so re-running after a clear
          // replays instead of double-booking — the same guarantee the seed's
          // own refusal gives, one layer down.
          idempotencyKey: `seed-inv-${context.id}-${variant._id.toString()}-${location}`,
        });

        rows += 1;
        movements += result.movements.length;
        units += quantity;
        booked.push(`${location} ${String(quantity)}`);
      }

      const article = articleNames.get(variant.product.toString()) ?? 'unknown article';
      const attributes = [variant.size, variant.color].filter((part) => part !== undefined);
      const label =
        attributes.length === 0 ? article : `${article} (${attributes.join(' / ')})`;

      logger.log(
        `  ${variant.sku.padEnd(24)} ${label.padEnd(42)} ` +
          `${booked.length === 0 ? 'no stock' : booked.join(', ')}`,
      );
    }

    logger.log(
      `Done: ${String(rows)} inventory row(s), ${String(movements)} movement(s), ` +
        `${String(units)} unit(s) booked in.`,
    );
  } catch (error: unknown) {
    if (error instanceof AppException) {
      // A validation failure or a refused operation is a usage problem here,
      // not a crash — report it plainly and exit non-zero.
      logger.error(error.message);
      process.exit(1);
    }
    throw error;
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  new Logger('SeedInventory').error(
    'Seeding failed',
    error instanceof Error ? error.stack : String(error),
  );
  process.exit(1);
});
