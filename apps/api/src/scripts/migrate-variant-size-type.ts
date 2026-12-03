/**
 * Variant identity migration: size types, normalised attributes, unique identity.
 *
 *   pnpm --filter @stocker/api migrate:variant-size-type
 *
 * WHAT THIS DOES, IN ORDER
 *   1. Backfills `sizeType: "BIG"` on every variant that has none.
 *   2. REPORTS variants missing a size or a colour. They are left alone: both
 *      are now required for new variants, and the app forces them to be filled
 *      in the first time such a variant is edited. Nothing is guessed.
 *   3. Computes the normalised size (UPPERCASE) and colour (Title Case) of every
 *      variant and looks for DUPLICATES — two variants of one product with the
 *      same size + colour + size type once normalised ("Black" and "black ").
 *      If any exist it LISTS them and STOPS before rewriting anything or
 *      building the index. Nothing is deleted: a duplicate may already carry
 *      stock, sales and purchase history, so a person decides which one to
 *      keep (deactivate the other or change its colour/size), then re-runs.
 *   4. Rewrites size/colour to their normalised form where they differ.
 *   5. Builds the unique `variant_identity` index on
 *      (company, product, size, color, sizeType).
 *
 * Idempotent: a second run finds nothing to backfill or rewrite, and the index
 * already exists. Exits non-zero while duplicates remain.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection, Types } from 'mongoose';

import { AppModule } from '@/app.module';
import { DEFAULT_SIZE_TYPE } from '@/modules/catalog/enums/size-type.enum';
import {
  normalizeVariantColor,
  normalizeVariantSize,
} from '@/modules/catalog/schemas/product-variant.schema';
import { announceScriptTarget } from './script-safety';

export interface VariantIdentityRow {
  id: string;
  company: string;
  product: string;
  sku: string;
  size: string;
  color: string;
  sizeType: string;
}

/**
 * Groups rows by their NORMALISED identity and returns every group with more
 * than one member. Pure, so the duplicate rule is unit-tested without a database.
 */
export function findIdentityDuplicates(
  rows: readonly VariantIdentityRow[],
): VariantIdentityRow[][] {
  const groups = new Map<string, VariantIdentityRow[]>();
  for (const row of rows) {
    const key = [
      row.company,
      row.product,
      normalizeVariantSize(row.size),
      normalizeVariantColor(row.color),
      row.sizeType,
    ].join('|');
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [row]);
    else group.push(row);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

interface RawVariant {
  _id: Types.ObjectId;
  company: Types.ObjectId;
  product: Types.ObjectId;
  sku: string;
  size?: unknown;
  color?: unknown;
  sizeType?: unknown;
}

async function articleNumbers(
  connection: Connection,
  productIds: readonly Types.ObjectId[],
): Promise<Map<string, string>> {
  const products = await connection
    .collection('products')
    .find({ _id: { $in: [...productIds] } }, { projection: { articleNo: 1 } })
    .toArray();
  return new Map(products.map((product) => [product._id.toString(), String(product['articleNo'])]));
}

async function run(connection: Connection, logger: Logger): Promise<boolean> {
  const variants = connection.collection<RawVariant>('product_variants');

  // 1. Backfill.
  const backfilled = await variants.updateMany(
    { sizeType: { $exists: false } },
    { $set: { sizeType: DEFAULT_SIZE_TYPE } },
  );
  logger.log(
    backfilled.modifiedCount === 0
      ? 'sizeType: every variant already has one.'
      : `sizeType: set BIG on ${String(backfilled.modifiedCount)} variant(s).`,
  );

  const all = await variants
    .find({}, { projection: { company: 1, product: 1, sku: 1, size: 1, color: 1, sizeType: 1 } })
    .toArray();
  const articles = await articleNumbers(connection, [...new Set(all.map((v) => v.product))]);
  const describe = (variant: { product: string | Types.ObjectId; sku: string }): string =>
    `${articles.get(variant.product.toString()) ?? '?'} / SKU ${variant.sku}`;

  // 2. Report incomplete variants.
  const incomplete = all.filter(
    (variant) =>
      typeof variant.size !== 'string' ||
      variant.size.trim() === '' ||
      typeof variant.color !== 'string' ||
      variant.color.trim() === '',
  );
  if (incomplete.length === 0) {
    logger.log('Size/colour: every variant has both.');
  } else {
    logger.warn(
      `Size/colour: ${String(incomplete.length)} variant(s) are missing one or both. ` +
        'They keep working; the app asks for both on their next edit:',
    );
    for (const variant of incomplete) {
      const missing = [
        typeof variant.size === 'string' && variant.size.trim() !== '' ? null : 'size',
        typeof variant.color === 'string' && variant.color.trim() !== '' ? null : 'colour',
      ].filter((part) => part !== null);
      logger.warn(`  - ${describe(variant)} (missing ${missing.join(' and ')})`);
    }
  }

  // 3. Duplicates, judged on normalised values, BEFORE any rewrite.
  const complete: VariantIdentityRow[] = all
    .filter(
      (variant): variant is RawVariant & { size: string; color: string } =>
        typeof variant.size === 'string' &&
        variant.size.trim() !== '' &&
        typeof variant.color === 'string' &&
        variant.color.trim() !== '',
    )
    .map((variant) => ({
      id: variant._id.toString(),
      company: variant.company.toString(),
      product: variant.product.toString(),
      sku: variant.sku,
      size: variant.size,
      color: variant.color,
      sizeType: typeof variant.sizeType === 'string' ? variant.sizeType : DEFAULT_SIZE_TYPE,
    }));

  const duplicates = findIdentityDuplicates(complete);
  if (duplicates.length > 0) {
    logger.error(
      `Found ${String(duplicates.length)} group(s) of duplicate variants (same product, size, ` +
        'colour and size type once normalised). Nothing was rewritten and the unique index ' +
        'was NOT built. Resolve each group, then re-run:',
    );
    for (const group of duplicates) {
      const first = group[0]!;
      logger.error(
        `  ${articles.get(first.product) ?? '?'} — ${normalizeVariantSize(first.size)} · ` +
          `${normalizeVariantColor(first.color)} · ${first.sizeType}:`,
      );
      for (const row of group) {
        logger.error(
          `      variant ${row.id}  SKU ${row.sku}  stored as "${row.size}" / "${row.color}"`,
        );
      }
    }
    return false;
  }

  // 4. Normalise.
  let rewritten = 0;
  for (const variant of all) {
    if (typeof variant.size !== 'string' || typeof variant.color !== 'string') continue;
    if (variant.size.trim() === '' || variant.color.trim() === '') continue;
    const size = normalizeVariantSize(variant.size);
    const color = normalizeVariantColor(variant.color);
    if (size === variant.size && color === variant.color) continue;
    await variants.updateOne({ _id: variant._id }, { $set: { size, color } });
    rewritten += 1;
  }
  logger.log(
    rewritten === 0
      ? 'Normalisation: every size and colour is already canonical.'
      : `Normalisation: rewrote size/colour on ${String(rewritten)} variant(s).`,
  );

  // 5. The index — same definition as ProductVariantSchema.
  await variants.createIndex(
    { company: 1, product: 1, size: 1, color: 1, sizeType: 1 },
    {
      unique: true,
      name: 'variant_identity',
      partialFilterExpression: {
        size: { $type: 'string' },
        color: { $type: 'string' },
        sizeType: { $type: 'string' },
      },
    },
  );
  logger.log('Index: variant_identity is in place.');
  return true;
}

async function main(): Promise<void> {
  const logger = new Logger('MigrateVariantSizeType');

  // Announced, not refused: a migration is a legitimate production operation.
  announceScriptTarget(logger, 'Running the variant size-type migration');
  const app = await NestFactory.createApplicationContext(AppModule, {
    abortOnError: false,
    logger: ['log', 'warn', 'error'],
  });

  let ok = false;
  try {
    // Raw collection, not the model: the model's setters and defaults would
    // hide exactly the stored values this migration has to inspect.
    ok = await run(app.get<Connection>(getConnectionToken()), logger);
    if (ok) logger.log('Migration complete.');
  } finally {
    await app.close();
  }
  if (!ok) process.exit(1);
}

// Only when run as a script, so the spec can import the pure helpers above.
if (require.main === module) {
  main().catch((error: unknown) => {
    new Logger('MigrateVariantSizeType').error(
      'Migration failed',
      error instanceof Error ? error.stack : String(error),
    );
    process.exit(1);
  });
}
