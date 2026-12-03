import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { RefreshToken, RefreshTokenSchema } from '@/modules/auth/schemas/refresh-token.schema';
import { UsersModule } from '@/modules/users/users.module';

import { CompaniesController, CompanyScopedController } from './companies.controller';
import { CompaniesService } from './companies.service';
import { CompanyUsersService } from './company-users.service';
import { MembershipsService } from './memberships.service';
import {
  CompanyMembership,
  CompanyMembershipSchema,
} from './schemas/company-membership.schema';
import { Company, CompanySchema } from './schemas/company.schema';

/**
 * Owns the tenant model: companies and the memberships that join users to them.
 *
 * `CompaniesService` is exported because AuthModule needs it — `/auth/me`
 * reports which companies the caller may enter, and that list comes from here.
 * The reverse dependency does not exist, so there is no cycle.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Company.name, schema: CompanySchema },
      { name: CompanyMembership.name, schema: CompanyMembershipSchema },
      // Read-write here only to revoke sessions on an administrator password
      // reset; AuthModule owns the collection.
      { name: RefreshToken.name, schema: RefreshTokenSchema },
    ]),
    UsersModule,
  ],
  controllers: [CompaniesController, CompanyScopedController],
  providers: [CompaniesService, MembershipsService, CompanyUsersService],
  exports: [CompaniesService, MembershipsService, CompanyUsersService, MongooseModule],
})
export class CompaniesModule {}
