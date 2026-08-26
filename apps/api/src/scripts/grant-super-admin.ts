/**
 * Promotes an existing account to platform operator.
 *
 *   pnpm --filter @stocker/api grant:super-admin -- you@example.com
 *
 * THE BOOTSTRAP ESCAPE HATCH, and deliberately the only one.
 *
 * Companies are created by a SUPER_ADMIN (`platform:company_create`), and
 * SUPER_ADMIN is not grantable over the API by anything — not registration, not
 * the member editor, not another SUPER_ADMIN. That is what makes privilege
 * escalation impossible from outside, and it also means a brand-new deployment
 * has nobody who can create the first company.
 *
 * This script closes that loop. It requires shell access to the server and the
 * database credentials, so the trust boundary is the machine rather than the
 * API. Run it once, then do everything else through the normal endpoints:
 *
 *   1. register an account through the app
 *   2. pnpm --filter @stocker/api grant:super-admin -- that@email
 *   3. POST /api/v1/companies  { name, adminEmail }   as that user
 *   4. the named admin manages the company from the app
 *
 * Pass `--revoke` to demote instead, which is how a promotion is undone.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { AppModule } from '@/app.module';
import { GlobalRole } from '@/modules/users/enums/global-role.enum';
import { UsersService } from '@/modules/users/users.service';
import { assertSafeScriptEnvironment } from './script-safety';

const REVOKE_FLAG = '--revoke';

/**
 * `pnpm run x -- foo` forwards the separator itself as an argument, so a bare
 * `--` has to be dropped here or it would be taken for the email address.
 */
function parseArgs(argv: readonly string[]): { email: string; revoke: boolean } | null {
  const args = argv
    .slice(2)
    .map((arg) => arg.trim())
    .filter((arg) => arg !== '' && arg !== '--');

  const revoke = args.includes(REVOKE_FLAG);
  const email = args.find((arg) => !arg.startsWith('-'));

  return email === undefined ? null : { email, revoke };
}

async function main(): Promise<void> {
  const logger = new Logger('GrantSuperAdmin');

  // BEFORE anything connects. A script that is going to refuse should not
  // first open a connection to the database it is refusing to touch.
  if (!assertSafeScriptEnvironment(logger, 'Changing a platform role')) {
    process.exit(1);
  }
  const parsed = parseArgs(process.argv);

  if (parsed === null) {
    logger.error(
      'Usage: pnpm --filter @stocker/api grant:super-admin -- <email> [--revoke]\n' +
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
    const user = await usersService.findByEmail(parsed.email);

    if (user === null) {
      // The email is echoed because whoever ran this typed it into their own
      // shell a moment ago; there is nothing to disclose.
      logger.error(`No account found for ${parsed.email}. Register it first, then re-run.`);
      process.exit(1);
    }

    const target = parsed.revoke ? GlobalRole.MEMBER : GlobalRole.SUPER_ADMIN;

    if (user.globalRole === target) {
      logger.log(`${parsed.email} is already ${target}. Nothing to do.`);
      return;
    }

    user.globalRole = target;
    await user.save();

    logger.log(`${parsed.email} is now ${target}.`);
    if (target === GlobalRole.SUPER_ADMIN) {
      logger.warn(
        'This account can now create companies platform-wide. ' +
          'It must sign out and back in for the change to reach its client.',
      );
    }
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  new Logger('GrantSuperAdmin').error(
    'Failed',
    error instanceof Error ? error.stack : String(error),
  );
  process.exit(1);
});
