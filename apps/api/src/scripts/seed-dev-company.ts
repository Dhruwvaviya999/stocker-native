/**
 * Creates a development company and installs an existing account as its ADMIN.
 *
 *   pnpm --filter @stocker/api seed:dev-company -- you@example.com "Acme Trading"
 *
 * WHY THIS EXISTS
 *
 * Companies are created by `POST /companies`, which needs a SUPER_ADMIN. That
 * is correct for production but a chore in development: promote an account,
 * sign in, find the token, post the body. This does the same thing in one
 * command, going through `CompaniesService` — the very code the endpoint calls
 * — so it cannot drift from the real behaviour or skip a rule.
 *
 * It grants NO platform authority. The account it names becomes an ADMIN of one
 * company and nothing more; `grant:super-admin` remains the only way to become
 * a platform operator.
 *
 * Safe to re-run: a company whose slug already exists is refused rather than
 * duplicated, and the script says so instead of failing noisily.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { AppException } from '@/common';
import { AppModule } from '@/app.module';
import { CompaniesService } from '@/modules/companies/companies.service';
import { toAuthUser } from '@/modules/users/dto/auth-user.dto';
import { UsersService } from '@/modules/users/users.service';
import { assertSafeScriptEnvironment } from './script-safety';

const DEFAULT_COMPANY_NAME = 'Stocker Dev';

function parseArgs(argv: readonly string[]): { email: string; name: string } | null {
  // `pnpm run x -- a b` forwards the separator itself, so drop a bare `--`.
  const args = argv
    .slice(2)
    .map((arg) => arg.trim())
    .filter((arg) => arg !== '' && arg !== '--');

  const email = args[0];
  if (email === undefined) {
    return null;
  }

  // Everything after the email is the name, so it need not be quoted.
  const rest = args.slice(1).join(' ').trim();
  return { email, name: rest === '' ? DEFAULT_COMPANY_NAME : rest };
}

async function main(): Promise<void> {
  const logger = new Logger('SeedDevCompany');

  // BEFORE anything connects. A script that is going to refuse should not
  // first open a connection to the database it is refusing to touch.
  if (!assertSafeScriptEnvironment(logger, 'Creating a development company')) {
    process.exit(1);
  }
  const parsed = parseArgs(process.argv);

  if (parsed === null) {
    logger.error(
      'Usage: pnpm --filter @stocker/api seed:dev-company -- <email> [company name]\n' +
        'The account must already exist; register it through the app first.',
    );
    process.exit(1);
  }

  const app = await NestFactory.createApplicationContext(AppModule, {
    abortOnError: false,
    // 'log' included: these scripts report what they changed, and that
    // report IS the output. Without it they run silently and you cannot tell
    // a successful migration from a no-op.
    logger: ['log', 'warn', 'error'],
  });

  try {
    const usersService = app.get(UsersService);
    const companiesService = app.get(CompaniesService);

    const user = await usersService.findByEmail(parsed.email);
    if (user === null) {
      logger.error(`No account found for ${parsed.email}. Register it first, then re-run.`);
      process.exit(1);
    }

    const existing = await companiesService.listForUser(user._id.toString());
    if (existing.length > 0) {
      logger.warn(
        `${parsed.email} already belongs to ${String(existing.length)} company/companies:`,
      );
      for (const entry of existing) {
        logger.warn(`  - ${entry.company.name} (${entry.company.slug}) as ${entry.role}`);
      }
      logger.warn('Creating another one anyway; pass a different name to avoid confusion.');
    }

    /*
     * The actor is the account being made administrator — this script has no
     * authenticated request behind it, and attributing the creation to the
     * person who ran it is the truthful answer available.
     *
     * `toAuthUser` rather than a hand-built object, so the audit record carries
     * exactly the shape a request would have produced.
     */
    const created = await companiesService.create(toAuthUser(user), {
      name: parsed.name,
      adminEmail: parsed.email,
    });

    logger.log(`Created "${created.company.name}" (slug: ${created.company.slug})`);
    logger.log(`${parsed.email} is now ${created.role} of it.`);
    logger.log('Sign out and back in on the device to pick the new company up.');
  } catch (error: unknown) {
    if (error instanceof AppException) {
      // A duplicate slug or a missing account is a usage problem, not a crash.
      logger.error(error.message);
      process.exit(1);
    }
    throw error;
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  new Logger('SeedDevCompany').error(
    'Failed',
    error instanceof Error ? error.stack : String(error),
  );
  process.exit(1);
});
