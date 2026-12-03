/**
 * Creates the development company and its three starter users.
 *
 *   pnpm --filter @stocker/api seed:dev-company                       # STEP, "Step Enterprise"
 *   pnpm --filter @stocker/api seed:dev-company -- ACME "Acme Shoes"  # any other code / name
 *
 * Creates the company with `admin01` (through `CompaniesService.create`, the
 * code `POST /companies` runs), then `manager01` and `staff01` (through
 * `MembershipsService.create`, the code `POST /companies/:id/members` runs), so
 * it cannot drift from the real behaviour or skip a rule.
 *
 * All three get the same password: STOCKER_SEED_PASSWORD if set, otherwise a
 * fixed development default printed at the end. Development only — the script
 * refuses to run with NODE_ENV=production.
 *
 * Safe to re-run: if the company code already exists, it reports the existing
 * users and changes nothing.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { AppException } from '@/common';
import { AppModule } from '@/app.module';
import { checkPassword, describePasswordProblem } from '@/modules/auth/dto/password-policy';
import type { CompanyContext } from '@/modules/authz/authz.types';
import { CompaniesService } from '@/modules/companies/companies.service';
import { CompanyRole } from '@/modules/companies/enums/company-role.enum';
import { MembershipsService } from '@/modules/companies/memberships.service';
import {
  CompanyMembership,
  type CompanyMembershipDocument,
} from '@/modules/companies/schemas/company-membership.schema';
import { toAuthUser } from '@/modules/users/dto/auth-user.dto';
import { UsersService } from '@/modules/users/users.service';
import { assertSafeScriptEnvironment } from './script-safety';

const DEFAULT_CODE = 'STEP';
const DEFAULT_COMPANY_NAME = 'Step Enterprise';
const PASSWORD_ENV = 'STOCKER_SEED_PASSWORD';
/** Development only. Meets the password policy (upper, lower, digit, 8+). */
const DEFAULT_PASSWORD = 'StepDev2026';

const STARTER_USERS: readonly { name: string; role: CompanyRole }[] = [
  { name: 'Store Manager', role: CompanyRole.MANAGER },
  { name: 'Shop Staff', role: CompanyRole.STAFF },
];

function parseArgs(argv: readonly string[]): { code: string; name: string } {
  // `pnpm run x -- a b` forwards the separator itself, so drop a bare `--`.
  const args = argv
    .slice(2)
    .map((arg) => arg.trim())
    .filter((arg) => arg !== '' && arg !== '--');

  const code = (args[0] ?? DEFAULT_CODE).toUpperCase();
  // Everything after the code is the name, so it need not be quoted.
  const rest = args.slice(1).join(' ').trim();
  const name = rest !== '' ? rest : code === DEFAULT_CODE ? DEFAULT_COMPANY_NAME : code;
  return { code, name };
}

async function main(): Promise<void> {
  const logger = new Logger('SeedDevCompany');

  // BEFORE anything connects. A script that is going to refuse should not
  // first open a connection to the database it is refusing to touch.
  if (!assertSafeScriptEnvironment(logger, 'Creating a development company')) {
    process.exit(1);
  }
  const parsed = parseArgs(process.argv);

  const supplied = process.env[PASSWORD_ENV];
  const password = supplied !== undefined && supplied !== '' ? supplied : DEFAULT_PASSWORD;
  const problem = checkPassword(password);
  if (problem !== null) {
    logger.error(`${PASSWORD_ENV} is not acceptable: ${describePasswordProblem(problem)}`);
    process.exit(1);
  }

  const app = await NestFactory.createApplicationContext(AppModule, {
    abortOnError: false,
    // 'log' included: these scripts report what they changed, and that
    // report IS the output.
    logger: ['log', 'warn', 'error'],
  });

  try {
    const companiesService = app.get(CompaniesService);
    const membershipsService = app.get(MembershipsService);
    const usersService = app.get(UsersService);
    const membershipModel = app.get<Model<CompanyMembershipDocument>>(
      getModelToken(CompanyMembership.name),
    );

    const existing = await companiesService.findByCode(parsed.code);
    if (existing !== null) {
      const members = await membershipModel
        .find({ company: existing._id })
        .sort({ username: 1 })
        .exec();
      logger.log(`"${existing.name}" (${existing.code}) already exists. Nothing changed.`);
      for (const member of members) {
        logger.log(`  - ${member.username} (${member.role}${member.isActive ? '' : ', inactive'})`);
      }
      return;
    }

    const created = await companiesService.create(null, {
      name: parsed.name,
      code: parsed.code,
      admin: { name: 'Company Admin', password },
    });

    const adminUser = await usersService.findById(created.admin.user.id);
    if (adminUser === null) {
      throw new Error('The administrator just created could not be read back.');
    }

    const context: CompanyContext = {
      id: created.company.id,
      code: created.company.code,
      name: created.company.name,
      membership: { id: created.admin.id, role: CompanyRole.ADMIN },
    };
    const actor = toAuthUser(adminUser);

    const usernames = [created.admin.username];
    for (const starter of STARTER_USERS) {
      const member = await membershipsService.create(context, actor, {
        name: starter.name,
        role: starter.role,
        password,
      });
      usernames.push(member.username);
    }

    logger.log(`Created "${created.company.name}" — company code ${created.company.code}`);
    logger.log(`Users: ${usernames.join(', ')}`);
    if (supplied === undefined || supplied === '') {
      logger.log(`Password for all three (development default): ${DEFAULT_PASSWORD}`);
    }
  } catch (error: unknown) {
    if (error instanceof AppException) {
      // A duplicate code or a rejected input is a usage problem, not a crash.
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
