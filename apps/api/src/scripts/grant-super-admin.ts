/**
 * Creates or promotes a platform operator (SUPER_ADMIN).
 *
 *   pnpm --filter @stocker/api grant:super-admin -- <username-or-email> [--revoke]
 *
 * THE BOOTSTRAP ESCAPE HATCH, and deliberately the only one.
 *
 * Companies are created by a SUPER_ADMIN (`platform:company_create`), and
 * SUPER_ADMIN is not grantable over the API by anything. There is no public
 * registration either. That is what makes privilege escalation impossible from
 * outside, and it also means a brand-new deployment has nobody who can create
 * the first company. This script closes that loop. It requires shell access to
 * the server and the database credentials, so the trust boundary is the
 * machine rather than the API.
 *
 *   - An account matching the identifier (platform username, or email when it
 *     contains `@`) is promoted.
 *   - Otherwise a new platform account is created with that identifier. Its
 *     password is read from STOCKER_SUPER_ADMIN_PASSWORD; when that is unset a
 *     random one is generated and printed ONCE.
 *
 * Then sign in through "Platform admin login" in the app (or
 * `POST /api/v1/auth/platform/login`) and create companies from there.
 *
 * Pass `--revoke` to demote instead, which is how a promotion is undone.
 */
import { randomBytes } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { AppModule } from '@/app.module';
import { checkPassword, describePasswordProblem } from '@/modules/auth/dto/password-policy';
import { PasswordService } from '@/modules/auth/password.service';
import { GlobalRole } from '@/modules/users/enums/global-role.enum';
import { UsersService } from '@/modules/users/users.service';
import { assertSafeScriptEnvironment } from './script-safety';

const REVOKE_FLAG = '--revoke';
const PASSWORD_ENV = 'STOCKER_SUPER_ADMIN_PASSWORD';
const PLATFORM_USERNAME_PATTERN = /^[a-z][a-z0-9._-]{2,31}$/;

/**
 * `pnpm run x -- foo` forwards the separator itself as an argument, so a bare
 * `--` has to be dropped here or it would be taken for the identifier.
 */
function parseArgs(argv: readonly string[]): { identifier: string; revoke: boolean } | null {
  const args = argv
    .slice(2)
    .map((arg) => arg.trim())
    .filter((arg) => arg !== '' && arg !== '--');

  const revoke = args.includes(REVOKE_FLAG);
  const identifier = args.find((arg) => !arg.startsWith('-'));

  return identifier === undefined ? null : { identifier: identifier.toLowerCase(), revoke };
}

/** 24 random bytes as base64url: 32 characters, comfortably past the policy. */
function generatePassword(): string {
  return randomBytes(24).toString('base64url');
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
      'Usage: pnpm --filter @stocker/api grant:super-admin -- <username-or-email> [--revoke]\n' +
        `A missing account is created; set ${PASSWORD_ENV} to choose its password.`,
    );
    process.exit(1);
  }

  const app = await NestFactory.createApplicationContext(AppModule, {
    abortOnError: false,
    // 'log' included: these scripts report what they changed, and that
    // report IS the output.
    logger: ['log', 'warn', 'error'],
  });

  try {
    const usersService = app.get(UsersService);
    // The hash comes along with this read and is never printed or serialised.
    const user = await usersService.findByPlatformIdentifierWithPassword(parsed.identifier);
    const target = parsed.revoke ? GlobalRole.MEMBER : GlobalRole.SUPER_ADMIN;

    if (user !== null) {
      if (user.globalRole === target) {
        logger.log(`${parsed.identifier} is already ${target}. Nothing to do.`);
        return;
      }
      user.globalRole = target;
      await user.save();
      logger.log(`${parsed.identifier} is now ${target}.`);
      return;
    }

    if (parsed.revoke) {
      logger.error(`No platform account found for ${parsed.identifier}.`);
      process.exit(1);
    }

    const isEmail = parsed.identifier.includes('@');
    if (!isEmail && !PLATFORM_USERNAME_PATTERN.test(parsed.identifier)) {
      logger.error(
        'A platform username must be 3-32 characters: a letter, then letters, digits, ".", "_" or "-".',
      );
      process.exit(1);
    }

    const supplied = process.env[PASSWORD_ENV];
    const password = supplied !== undefined && supplied !== '' ? supplied : generatePassword();
    const problem = checkPassword(password);
    if (problem !== null) {
      logger.error(`${PASSWORD_ENV} is not acceptable: ${describePasswordProblem(problem)}`);
      process.exit(1);
    }

    const passwordHash = await app.get(PasswordService).hash(password);
    await usersService.create({
      name: 'Platform Admin',
      ...(isEmail ? { email: parsed.identifier } : { platformUsername: parsed.identifier }),
      passwordHash,
      globalRole: GlobalRole.SUPER_ADMIN,
    });

    logger.log(`Created platform account ${parsed.identifier} (SUPER_ADMIN).`);
    if (supplied === undefined || supplied === '') {
      // Printed once, to the shell of the person who ran this. It is not
      // stored anywhere else in plain text.
      logger.warn(`Generated password (shown once): ${password}`);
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
