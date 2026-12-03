/**
 * Purchase-order status and movement-type migration.
 *
 *   pnpm --filter @stocker/api migrate:movement-types
 *
 * WHAT THIS DOES
 *   purchase_orders      status ORDERED -> PENDING, PARTIALLY_RECEIVED -> PARTIAL.
 *   inventory_movements  the generic RETURN is split by what each one was:
 *     - referenceType SALE      -> SALES_RETURN (a sale return)
 *     - no referenceType        -> SALES_RETURN (the manual return operation:
 *                                  goods coming back IN; every RETURN ever
 *                                  written increased stock, and returns to a
 *                                  supplier did not exist). Listed, so they can
 *                                  be checked.
 *     - any other referenceType -> NOT GUESSED. Reported and left as RETURN;
 *                                  the script exits non-zero until a person
 *                                  decides what each one is.
 *
 * Old audit records keep their `INVENTORY_RETURN` action: the audit trail is a
 * record of what was written at the time, and that action still reads.
 *
 * Idempotent: a second run finds nothing to convert and says so.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';

import { AppModule } from '@/app.module';
import { MovementReferenceType, MovementType } from '@/modules/inventory/enums/movement-type.enum';
import { PurchaseOrderStatus } from '@/modules/purchasing/enums/purchase-order-status.enum';
import { announceScriptTarget } from './script-safety';

const LEGACY_RETURN = 'RETURN';

export const LEGACY_PO_STATUS: Readonly<Record<string, PurchaseOrderStatus>> = {
  ORDERED: PurchaseOrderStatus.PENDING,
  PARTIALLY_RECEIVED: PurchaseOrderStatus.PARTIAL,
};

/**
 * What a legacy RETURN movement becomes, or `null` when that cannot be decided
 * from the stored data. Pure, so the rule is unit-tested without a database.
 */
export function classifyLegacyReturn(referenceType: unknown): MovementType | null {
  if (referenceType === undefined || referenceType === null) return MovementType.SALES_RETURN;
  if (referenceType === MovementReferenceType.SALE) return MovementType.SALES_RETURN;
  return null;
}

async function migratePurchaseOrders(connection: Connection, logger: Logger): Promise<void> {
  const orders = connection.collection('purchase_orders');
  for (const [from, to] of Object.entries(LEGACY_PO_STATUS)) {
    const result = await orders.updateMany({ status: from }, { $set: { status: to } });
    logger.log(`Purchase orders: ${from} -> ${to}: ${String(result.modifiedCount)}`);
  }
}

/** Returns false when undecidable RETURN movements remain. */
async function migrateMovements(connection: Connection, logger: Logger): Promise<boolean> {
  const movements = connection.collection('inventory_movements');

  const fromSales = await movements.updateMany(
    { type: LEGACY_RETURN, referenceType: MovementReferenceType.SALE },
    { $set: { type: MovementType.SALES_RETURN } },
  );
  logger.log(`Movements: sale returns -> SALES_RETURN: ${String(fromSales.modifiedCount)}`);

  const manual = await movements
    .find(
      { type: LEGACY_RETURN, referenceType: { $exists: false } },
      { projection: { _id: 1, company: 1, location: 1, quantity: 1, createdAt: 1 } },
    )
    .toArray();
  if (manual.length > 0) {
    await movements.updateMany(
      { _id: { $in: manual.map((movement) => movement._id) } },
      { $set: { type: MovementType.SALES_RETURN } },
    );
    logger.log(
      `Movements: manual returns (no reference) -> SALES_RETURN: ${String(manual.length)}. ` +
        'These increased stock when written; listed for checking:',
    );
    for (const movement of manual) {
      logger.log(
        `  - ${movement._id.toString()}  ${String(movement['location'])}  ` +
          `qty ${String(movement['quantity'])}  ${new Date(movement['createdAt'] as Date).toISOString()}`,
      );
    }
  } else {
    logger.log('Movements: no manual returns to convert.');
  }

  const undecided = await movements
    .find({ type: LEGACY_RETURN }, { projection: { _id: 1, referenceType: 1, referenceId: 1 } })
    .toArray();
  if (undecided.length === 0) {
    logger.log('Movements: no RETURN movements remain.');
    return true;
  }

  // Double-check against the pure rule so the script and its spec cannot drift.
  const stillUndecided = undecided.filter((m) => classifyLegacyReturn(m['referenceType']) === null);
  logger.error(
    `Movements: ${String(stillUndecided.length)} RETURN movement(s) have a reference this ` +
      'migration cannot classify. They were NOT changed — decide each one, set its type to ' +
      'SALES_RETURN or PURCHASE_RETURN, then re-run:',
  );
  for (const movement of stillUndecided) {
    logger.error(
      `  - ${movement._id.toString()}  referenceType ${String(movement['referenceType'])}  ` +
        `referenceId ${String(movement['referenceId'])}`,
    );
  }
  return false;
}

async function main(): Promise<void> {
  const logger = new Logger('MigrateMovementTypes');

  // Announced, not refused: a migration is a legitimate production operation.
  announceScriptTarget(logger, 'Running the PO status / movement type migration');
  const app = await NestFactory.createApplicationContext(AppModule, {
    abortOnError: false,
    logger: ['log', 'warn', 'error'],
  });

  let ok = false;
  try {
    // Raw collections: the legacy values no longer exist in the schema enums.
    const connection = app.get<Connection>(getConnectionToken());
    await migratePurchaseOrders(connection, logger);
    ok = await migrateMovements(connection, logger);
    if (ok) logger.log('Migration complete.');
  } finally {
    await app.close();
  }
  if (!ok) process.exit(1);
}

// Only when run as a script, so the spec can import the pure helpers above.
if (require.main === module) {
  main().catch((error: unknown) => {
    new Logger('MigrateMovementTypes').error(
      'Migration failed',
      error instanceof Error ? error.stack : String(error),
    );
    process.exit(1);
  });
}
