/**
 * Phase 11 -> Phase 12 inventory migration.
 *
 *   pnpm --filter @stocker/api migrate:phase12
 *
 * Phase 12 adds a PERSISTED stock state to every inventory position, plus the
 * reorder policy it is derived from. Positions written before this phase have
 * none of those fields, which makes them invisible to the low-stock screen and
 * to the dashboard counts — both of which filter on `stockState` in order to
 * ride the new indexes rather than scanning quantities.
 *
 * WHAT THIS DOES
 *   reorderPoint / reorderTarget  -> null   (no policy; nobody has set one yet)
 *   isReorderEnabled              -> true   (the schema default)
 *   stockState                    -> derived from the CURRENT quantity
 *   previousStockState            -> the same value as stockState
 *   stateVersion                  -> 0
 *
 * WHY previousStockState EQUALS stockState, AND WHY stateVersion IS ZERO
 * Both are deliberate, and together they make the migration silent.
 *
 * `shouldNotifyTransition` reads a notification-worthy event as "the state
 * changed". Writing the two fields equal means every migrated position reads as
 * "no transition", so back-filling a warehouse full of empty positions does not
 * produce a notification storm for events that happened weeks ago. Section 11's
 * anti-spam rule is about repeated alerts for one condition; an alert for a
 * condition nobody just caused is the same problem wearing a different hat.
 *
 * Starting `stateVersion` at zero means the FIRST real transition after the
 * migration bumps it to 1 and is announced normally. Nothing is lost — only the
 * history that was never recorded in the first place.
 *
 * WHAT IT DOES NOT DO
 *   It sets no thresholds. There is no defensible way to guess what "low" means
 *   for somebody else's stock, and a guessed threshold is worse than none: it
 *   would either cry wolf or stay quiet, and in both cases a person would trust
 *   a number nobody chose. Reorder points are set per position, by a manager,
 *   through `PATCH /inventory/:id/reorder-settings`.
 *
 *   It creates no notifications, and it touches no other collection.
 *
 * Idempotent: it only matches documents that lack `stockState`, so a second run
 * reports nothing to do. Safe to run against a live database — it never changes
 * a quantity.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';

import { AppModule } from '@/app.module';
import { StockState } from '@/modules/inventory/enums/stock-state.enum';
import { Inventory } from '@/modules/inventory/schemas/inventory.schema';

import { announceScriptTarget } from './script-safety';

async function main(): Promise<void> {
  const logger = new Logger('MigratePhase12');

  // Announced, not refused: back-filling a derived field is a legitimate
  // production operation. See `announceScriptTarget`.
  announceScriptTarget(logger, 'Running the Phase 12 inventory migration');

  const app = await NestFactory.createApplicationContext(AppModule, {
    abortOnError: false,
    logger: ['log', 'warn', 'error'],
  });

  try {
    const connection = app.get<Connection>(getConnectionToken());
    // The DRIVER collection, reached through the model so the collection name
    // comes from Mongoose rather than from a guess at its pluralisation — but
    // used raw, so the pipeline update below goes straight to the server
    // without needing Mongoose's `updatePipeline` opt-in.
    const inventory = connection.model(Inventory.name).collection;

    const pending = await inventory.countDocuments({ stockState: { $exists: false } });
    if (pending === 0) {
      logger.log('Nothing to migrate — every position already carries a stock state.');
      return;
    }

    logger.log(`Found ${String(pending)} position(s) without a stock state.`);

    /*
     * ONE PIPELINE UPDATE, NOT A LOOP.
     *
     * The state depends on the document's own quantity, so a plain `$set` with
     * a constant cannot express it. An aggregation-pipeline update can, and it
     * does the whole collection server-side in a single command rather than
     * pulling every position into this process to decide one field.
     *
     * The `$switch` is the same rule as `calculateStockState` and
     * `stateExpression`: at-or-below zero is OUT_OF_STOCK unconditionally, and
     * with no reorder point nothing else can be LOW. There is no third
     * implementation being introduced here — with no policy to compare against,
     * the only reachable outcomes are OUT_OF_STOCK and NORMAL.
     */
    const result = await inventory.updateMany({ stockState: { $exists: false } }, [
      {
        $set: {
          reorderPoint: { $ifNull: ['$reorderPoint', null] },
          reorderTarget: { $ifNull: ['$reorderTarget', null] },
          isReorderEnabled: { $ifNull: ['$isReorderEnabled', true] },
          stateVersion: { $ifNull: ['$stateVersion', 0] },
          stockState: {
            $cond: [
              { $lte: [{ $ifNull: ['$quantity', 0] }, 0] },
              StockState.OUT_OF_STOCK,
              StockState.NORMAL,
            ],
          },
        },
      },
      // Equal to `stockState`, so the position reads as "no transition".
      { $set: { previousStockState: '$stockState' } },
    ]);

    logger.log(`Back-filled: ${String(result.modifiedCount)} position(s).`);

    const [empty, normal] = await Promise.all([
      inventory.countDocuments({ stockState: StockState.OUT_OF_STOCK }),
      inventory.countDocuments({ stockState: StockState.NORMAL }),
    ]);
    logger.log(`Now out of stock: ${String(empty)}; normal: ${String(normal)}.`);
    logger.log(
      'No reorder points were set. Until a manager sets one, a position can only ' +
        'be NORMAL or OUT_OF_STOCK — nothing can be LOW without a threshold to be low against.',
    );

    logger.log('Run `pnpm --filter @stocker/api sync:indexes` if you have not already.');
    logger.log('Migration complete.');
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  new Logger('MigratePhase12').error(
    'Migration failed',
    error instanceof Error ? error.stack : String(error),
  );
  process.exit(1);
});
