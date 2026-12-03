/**
 * Phase 2 -> Phase 3 user migration.
 *
 *   pnpm --filter @stocker/api migrate:phase3
 *
 * Phase 2 stored a single `User.role` holding SUPER_ADMIN / ADMIN / MANAGER /
 * STAFF. Phase 3 splits that in two: `User.globalRole` (platform authority) and
 * `CompanyMembership.role` (authority inside one company).
 *
 * WHAT THIS DOES
 *   role: 'SUPER_ADMIN'  -> globalRole: 'SUPER_ADMIN'   (platform operator)
 *   role: anything else  -> globalRole: 'MEMBER'        (the safe default)
 *   then removes the dead `role` field.
 *
 * WHAT IT DOES NOT DO
 *   It creates no companies and no memberships. A Phase 2 ADMIN was an admin of
 *   nothing in particular — there were no companies — so inventing one would be
 *   guessing at intent. Those users become MEMBER and are added to a company by
 *   an administrator, which is the same path everyone else takes.
 *
 * Idempotent: running it twice is harmless, and it reports what it changed
 * rather than mutating silently.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';

import { AppModule } from '@/app.module';
import { GlobalRole } from '@/modules/users/enums/global-role.enum';
import { announceScriptTarget } from './script-safety';

const LEGACY_SUPER_ADMIN = 'SUPER_ADMIN';

async function main(): Promise<void> {
  const logger = new Logger('MigratePhase3');

  // Announced, not refused: creating indexes and running a migration are
  // legitimate production operations. See `announceScriptTarget`.
  announceScriptTarget(logger, 'Running the Phase 3 migration');
  const app = await NestFactory.createApplicationContext(AppModule, {
    abortOnError: false,
    // 'log' included: these scripts report what they changed, and that
    // report IS the output. Without it they run silently and you cannot tell
    // a successful migration from a no-op.
    logger: ['log', 'warn', 'error'],
  });

  try {
    const connection = app.get<Connection>(getConnectionToken());
    // The raw collection, not the model: `role` no longer exists on the schema,
    // so Mongoose would strip it from any filter or update we built.
    const users = connection.collection('users');

    const pending = await users.countDocuments({ role: { $exists: true } });
    if (pending === 0) {
      logger.log('Nothing to migrate — no user document still carries `role`.');
      return;
    }

    logger.log(`Found ${String(pending)} user(s) with a legacy \`role\` field.`);

    const promoted = await users.updateMany(
      { role: LEGACY_SUPER_ADMIN },
      { $set: { globalRole: GlobalRole.SUPER_ADMIN }, $unset: { role: '' } },
    );

    const demoted = await users.updateMany(
      { role: { $exists: true } },
      { $set: { globalRole: GlobalRole.MEMBER }, $unset: { role: '' } },
    );

    logger.log(`Kept as platform operators (SUPER_ADMIN): ${String(promoted.modifiedCount)}`);
    logger.log(`Mapped to MEMBER: ${String(demoted.modifiedCount)}`);

    // Backstop for documents that predate `globalRole` entirely but had no
    // `role` either, which the two updates above would not have touched.
    const backfilled = await users.updateMany(
      { globalRole: { $exists: false } },
      { $set: { globalRole: GlobalRole.MEMBER } },
    );
    if (backfilled.modifiedCount > 0) {
      logger.log(`Back-filled a missing globalRole on: ${String(backfilled.modifiedCount)}`);
    }

    logger.log('Migration complete.');
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  new Logger('MigratePhase3').error(
    'Migration failed',
    error instanceof Error ? error.stack : String(error),
  );
  process.exit(1);
});
