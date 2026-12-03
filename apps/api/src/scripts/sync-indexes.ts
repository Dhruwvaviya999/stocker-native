/**
 * Creates every index the application declares.
 *
 *   pnpm --filter @stocker/api sync:indexes
 *
 * WHY THIS EXISTS
 *
 * `DatabaseModule` sets `autoIndex: false` in production, because building
 * indexes on every boot is a startup tax. That means a production database does
 * NOT get new indexes automatically — a deploy that adds one must run this.
 *
 * Skipping it is not a performance problem, it is a CORRECTNESS problem: the
 * uniqueness rules for article numbers, SKUs, barcodes and taxonomy names are
 * enforced by unique indexes. Without them the application checks still run,
 * but two concurrent requests can both pass and both write.
 *
 * Safe to re-run: `syncIndexes()` creates what is missing and leaves the rest.
 * It also DROPS indexes the schemas no longer declare, which is what keeps a
 * renamed index from lingering.
 *
 * EVERY REGISTERED MODEL, discovered from the connection rather than listed
 * here — so a phase that adds a collection needs no edit to this file. What a
 * phase DOES owe is a deploy that runs this, because the new indexes are not
 * decoration:
 *
 *   Phase 12 adds `(company, stockState, updatedAt)` and
 *   `(company, location, stockState, updatedAt)` on inventory, which are what
 *   keep the low-stock screen and the dashboard counts off a collection scan;
 *   and a UNIQUE PARTIAL index on notifications,
 *   `(company, recipient, referenceId, stateVersion, type)`, which is not a
 *   performance index at all — it is the guarantee that one stock-state
 *   crossing produces one notification per person. Without it, two concurrent
 *   writers can both decide to notify and both succeed.
 *
 *   Phase 14 adds four to `audit_logs` — the default feed and one per filter,
 *   each ending in `_id` so the sort is served by the index rather than by a
 *   blocking in-memory sort of every matching record. That collection grows
 *   without bound and is never pruned, so it is the one where an unindexed sort
 *   is guaranteed to become an outage rather than merely risking one. See
 *   `docs/audit.md`.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';

import { AppModule } from '@/app.module';
import { announceScriptTarget } from './script-safety';

async function main(): Promise<void> {
  const logger = new Logger('SyncIndexes');

  // Announced, not refused: creating indexes and running a migration are
  // legitimate production operations. See `announceScriptTarget`.
  announceScriptTarget(logger, 'Synchronising database indexes');
  const app = await NestFactory.createApplicationContext(AppModule, {
    abortOnError: false,
    // 'log' included: these scripts report what they changed, and that
    // report IS the output. Without it they run silently and you cannot tell
    // a successful migration from a no-op.
    logger: ['log', 'warn', 'error'],
  });

  try {
    const connection = app.get<Connection>(getConnectionToken());
    const modelNames = connection.modelNames().sort();

    logger.log(`Syncing indexes for ${String(modelNames.length)} model(s) in "${connection.name}"`);

    for (const modelName of modelNames) {
      const model = connection.model(modelName);
      // Returns the names of indexes it DROPPED; created ones are silent, so
      // the count is read back afterwards to report something useful.
      const dropped = await model.syncIndexes();
      const indexes = await model.collection.indexes();

      const summary = indexes
        .map((index) => {
          const flags = [
            index['unique'] === true ? 'unique' : null,
            index['partialFilterExpression'] === undefined ? null : 'partial',
            index['expireAfterSeconds'] === undefined ? null : 'ttl',
          ].filter((flag): flag is string => flag !== null);

          return flags.length === 0
            ? String(index.name)
            : `${String(index.name)} (${flags.join(', ')})`;
        })
        .join(', ');

      logger.log(`  ${modelName}: ${summary}`);
      if (dropped.length > 0) {
        logger.warn(`  ${modelName}: dropped ${dropped.join(', ')}`);
      }
    }

    logger.log('Index sync complete.');
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  new Logger('SyncIndexes').error(
    'Index sync failed',
    error instanceof Error ? error.stack : String(error),
  );
  process.exit(1);
});
