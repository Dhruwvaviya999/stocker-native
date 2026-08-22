import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { MongooseModule } from '@nestjs/mongoose';

import {
  Company,
  CompanySchema,
} from '@/modules/companies/schemas/company.schema';
import {
  CompanyMembership,
  CompanyMembershipSchema,
} from '@/modules/companies/schemas/company-membership.schema';

import { CompanyContextGuard } from './guards/company-context.guard';
import { PermissionsGuard } from './guards/permissions.guard';

/**
 * The authorisation layer, registered globally.
 *
 * GUARD ORDER MATTERS and is set by the order of these providers. Nest runs
 * global guards in registration order, and AppModule imports AuthModule (which
 * registers JwtAuthGuard) before this one, giving:
 *
 *   JwtAuthGuard -> CompanyContextGuard -> PermissionsGuard
 *
 * Reordering them breaks the chain silently: CompanyContextGuard would find no
 * authenticated user, and PermissionsGuard would find no permissions.
 *
 * The models are registered with `forFeature` here rather than importing
 * CompaniesModule, so the guards can read companies and memberships without the
 * authorisation layer and the companies module depending on each other —
 * CompaniesModule needs the guards, so the reverse import would be a cycle.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Company.name, schema: CompanySchema },
      { name: CompanyMembership.name, schema: CompanyMembershipSchema },
    ]),
  ],
  providers: [
    { provide: APP_GUARD, useClass: CompanyContextGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
  exports: [MongooseModule],
})
export class AuthzModule {}
