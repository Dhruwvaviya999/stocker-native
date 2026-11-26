/**
 * Company identity migration: slugs become codes, memberships get usernames.
 *
 *   pnpm --filter @stocker/api migrate:company-identity
 *   pnpm --filter @stocker/api sync:indexes          # afterwards, in production
 *
 * WHAT THIS DOES
 *   companies     `slug: "step-enterprise"` -> `code: "STEPENTERPRI"` (uppercase
 *                 letters/digits, max 12, de-duplicated with a numeric suffix),
 *                 then removes `slug`. The old unique `slug_1` index is dropped
 *                 first — with it in place, two companies without a slug would
 *                 collide on null — and a unique `code_1` index is created.
 *   memberships   every membership without a `username` gets `<role><NN>`
 *                 (admin01, staff02, ...) in creation order, numbered after any
 *                 username already present in that company. The per-company
 *                 username counters are raised to match, so the next user an
 *                 administrator creates does not collide.
 *   users         the unique `email_1` index becomes PARTIAL, because email is
 *                 now optional and a plain unique index admits only one user
 *                 without one.
 *
 * The generated codes are printed: tell each company its code, since every
 * member types it at login. A code can be changed afterwards directly in the
 * database; nothing references it.
 *
 * Idempotent: a second run finds nothing to convert and says so.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Collection, Connection, ObjectId } from 'mongoose';

import { AppModule } from '@/app.module';
import {
  formatUsername,
  parseUsernameNumber,
  USERNAME_SEQUENCE_YEAR,
  usernameSequencePurpose,
} from '@/modules/companies/company-users.service';
import { CompanyRole } from '@/modules/companies/enums/company-role.enum';
import {
  COMPANY_CODE_MAX_LENGTH,
  COMPANY_CODE_MIN_LENGTH,
} from '@/modules/companies/schemas/company.schema';
import { sequenceCounterId } from '@/modules/sequences/schemas/sequence-counter.schema';
import { announceScriptTarget } from './script-safety';

const ROLES: readonly CompanyRole[] = [CompanyRole.ADMIN, CompanyRole.MANAGER, CompanyRole.STAFF];

/** `step-enterprise` -> `STEPENTERPRI`; never shorter than the minimum. */
export function codeBaseFrom(source: string): string {
  let base = source.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z]/.test(base)) base = `C${base}`;
  base = base.slice(0, COMPANY_CODE_MAX_LENGTH);
  return base.padEnd(COMPANY_CODE_MIN_LENGTH, 'X');
}

function uniqueCode(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const tail = String(suffix);
    const candidate = `${base.slice(0, COMPANY_CODE_MAX_LENGTH - tail.length)}${tail}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error(`Could not find a free company code for ${base}.`);
}

async function indexNamed(
  collection: Collection,
  name: string,
): Promise<{ name?: string; partialFilterExpression?: unknown } | undefined> {
  const indexes = await collection.indexes();
  return indexes.find((index) => index.name === name);
}

async function migrateCompanies(connection: Connection, logger: Logger): Promise<void> {
  const companies = connection.collection('companies');

  if ((await indexNamed(companies, 'slug_1')) !== undefined) {
    await companies.dropIndex('slug_1');
    logger.log('Dropped the old unique index slug_1.');
  }

  const all = await companies.find({}, { projection: { name: 1, slug: 1, code: 1 } }).toArray();
  const taken = new Set(
    all.map((doc) => doc['code']).filter((code): code is string => typeof code === 'string'),
  );

  let converted = 0;
  for (const doc of all) {
    if (typeof doc['code'] === 'string') continue;
    const source =
      typeof doc['slug'] === 'string' && doc['slug'] !== '' ? doc['slug'] : String(doc['name']);
    const code = uniqueCode(codeBaseFrom(source), taken);
    taken.add(code);
    await companies.updateOne({ _id: doc._id }, { $set: { code }, $unset: { slug: '' } });
    logger.log(`  ${String(doc['name'])}: ${String(doc['slug'] ?? '(no slug)')} -> ${code}`);
    converted += 1;
  }

  const leftover = await companies.updateMany(
    { slug: { $exists: true } },
    { $unset: { slug: '' } },
  );

  await companies.createIndex({ code: 1 }, { unique: true, name: 'code_1' });

  logger.log(
    converted === 0
      ? 'Companies: nothing to convert.'
      : `Companies: converted ${String(converted)} slug(s) to codes.`,
  );
  if (leftover.modifiedCount > 0) {
    logger.log(`Companies: removed a stale slug from ${String(leftover.modifiedCount)}.`);
  }
}

async function migrateMemberships(connection: Connection, logger: Logger): Promise<void> {
  const memberships = connection.collection('company_memberships');
  const counters = connection.collection<{ _id: string; seq: number }>('sequence_counters');

  const companyIds = (await memberships.distinct('company', {
    username: { $exists: false },
  })) as ObjectId[];

  if (companyIds.length === 0) {
    logger.log('Memberships: every membership already has a username.');
    return;
  }

  let assigned = 0;
  for (const companyId of companyIds) {
    const rows = await memberships
      .find({ company: companyId }, { projection: { role: 1, username: 1, createdAt: 1 } })
      .sort({ createdAt: 1, _id: 1 })
      .toArray();

    for (const role of ROLES) {
      const ofRole = rows.filter((row) => row['role'] === role);
      let highest = 0;
      for (const row of ofRole) {
        if (typeof row['username'] !== 'string') continue;
        highest = Math.max(highest, parseUsernameNumber(role, row['username']) ?? 0);
      }

      for (const row of ofRole) {
        if (typeof row['username'] === 'string') continue;
        highest += 1;
        await memberships.updateOne(
          { _id: row._id },
          { $set: { username: formatUsername(role, highest) } },
        );
        assigned += 1;
      }

      if (highest > 0) {
        const id = sequenceCounterId(
          companyId.toString(),
          usernameSequencePurpose(role),
          USERNAME_SEQUENCE_YEAR,
        );
        await counters.updateOne(
          { _id: id },
          { $max: { seq: highest }, $setOnInsert: { createdAt: new Date() }, $currentDate: { updatedAt: true } },
          { upsert: true },
        );
      }
    }
  }

  logger.log(
    `Memberships: assigned ${String(assigned)} username(s) across ${String(companyIds.length)} company/companies.`,
  );
}

async function migrateUserEmailIndex(connection: Connection, logger: Logger): Promise<void> {
  const users = connection.collection('users');
  const existing = await indexNamed(users, 'email_1');

  if (existing !== undefined && existing.partialFilterExpression !== undefined) {
    logger.log('Users: email index is already partial.');
    return;
  }
  if (existing !== undefined) {
    await users.dropIndex('email_1');
  }
  await users.createIndex(
    { email: 1 },
    { unique: true, name: 'email_1', partialFilterExpression: { email: { $type: 'string' } } },
  );
  logger.log('Users: email_1 is now a partial unique index (email optional).');
}

async function main(): Promise<void> {
  const logger = new Logger('MigrateCompanyIdentity');

  // Announced, not refused: a migration is a legitimate production operation.
  announceScriptTarget(logger, 'Running the company identity migration');
  const app = await NestFactory.createApplicationContext(AppModule, {
    abortOnError: false,
    logger: ['log', 'warn', 'error'],
  });

  try {
    // Raw collections, not models: `slug` no longer exists on the schema, so
    // Mongoose would strip it from every filter and update built here.
    const connection = app.get<Connection>(getConnectionToken());
    await migrateCompanies(connection, logger);
    await migrateMemberships(connection, logger);
    await migrateUserEmailIndex(connection, logger);
    logger.log('Migration complete. Tell each company its code — members need it to sign in.');
  } finally {
    await app.close();
  }
}

// Only when run as a script, so the spec can import the pure helpers above.
if (require.main === module) {
  main().catch((error: unknown) => {
    new Logger('MigrateCompanyIdentity').error(
      'Migration failed',
      error instanceof Error ? error.stack : String(error),
    );
    process.exit(1);
  });
}
