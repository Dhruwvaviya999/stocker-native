import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post } from '@nestjs/common';

import { CompanyFromParam } from '@/modules/authz/decorators/company-scope.decorator';
import { CurrentCompany } from '@/modules/authz/decorators/current-company.decorator';
import { RequirePermissions } from '@/modules/authz/decorators/require-permissions.decorator';
import type { CompanyContext } from '@/modules/authz/authz.types';
import { CurrentUser } from '@/modules/auth/decorators/current-user.decorator';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';

import { CompaniesService } from './companies.service';
import type {
  CompanyMemberView,
  CompanyMembershipView,
  CompanyView,
} from './dto/company-response.dto';
import {
  AddMemberDto,
  CreateCompanyDto,
  UpdateCompanyDto,
  UpdateMemberDto,
} from './dto/company-request.dto';
import { MembershipsService } from './memberships.service';

/**
 * Platform-level company operations.
 *
 * Kept on a separate controller from the company-scoped routes below because
 * they authorise completely differently: these need a global role and NO
 * company context, those need a verified membership. Mixing them on one
 * controller would mean class-level metadata that is wrong for half the routes.
 *
 * Served under the `api/v1` prefix, so these are `/api/v1/companies`.
 */
@Controller('companies')
export class CompaniesController {
  constructor(private readonly companiesService: CompaniesService) {}

  /**
   * Creates a company and installs its first ADMIN in one operation.
   *
   * SUPER_ADMIN only. Deliberately not self-service: section 14 rules out
   * letting an ordinary account create tenants, and an open endpoint here would
   * let anyone who can register mint companies at will.
   */
  @RequirePermissions('platform:company_create')
  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateCompanyDto,
  ): Promise<CompanyMembershipView> {
    return this.companiesService.create(user, dto);
  }

  /**
   * The caller's OWN companies — the ones they hold an active membership in.
   *
   * No permission required beyond authentication: reading which companies you
   * belong to is not a privileged act, and the result is scoped to the caller
   * by construction. This is what feeds the mobile company selector.
   */
  @Get('mine')
  listMine(@CurrentUser() user: AuthUser): Promise<CompanyMembershipView[]> {
    return this.companiesService.listForUser(user.id);
  }

  /** Every company on the platform. SUPER_ADMIN only. */
  @RequirePermissions('platform:company_list')
  @Get()
  listAll(): Promise<CompanyView[]> {
    return this.companiesService.listAll();
  }
}

/**
 * Company-SCOPED routes.
 *
 * `@CompanyFromParam('companyId')` tells CompanyContextGuard to take the tenant
 * from the path rather than the `X-Company-Id` header, and the guard verifies
 * membership before any handler here runs. So every method below receives a
 * `CompanyContext` that has already been proven to belong to the caller — which
 * is why none of them accepts a company id as an argument.
 */
@Controller('companies/:companyId')
@CompanyFromParam('companyId')
export class CompanyScopedController {
  constructor(
    private readonly companiesService: CompaniesService,
    private readonly membershipsService: MembershipsService,
  ) {}

  @RequirePermissions('company:read')
  @Get()
  async get(@CurrentCompany() company: CompanyContext): Promise<CompanyView> {
    const document = await this.companiesService.findByIdOrThrow(company.id);
    return {
      id: document._id.toString(),
      name: document.name,
      slug: document.slug,
      isActive: document.isActive,
    };
  }

  @RequirePermissions('company:update')
  @Patch()
  update(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateCompanyDto,
  ): Promise<CompanyView> {
    // The company comes from the verified context, never from the body or the
    // path — and so does the actor the audit record will name.
    return this.companiesService.update(company, user, dto);
  }

  @RequirePermissions('company:manage_users')
  @Get('members')
  listMembers(@CurrentCompany() company: CompanyContext): Promise<CompanyMemberView[]> {
    return this.membershipsService.list(company);
  }

  @RequirePermissions('company:manage_users')
  @Post('members')
  @HttpCode(HttpStatus.CREATED)
  addMember(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Body() dto: AddMemberDto,
  ): Promise<CompanyMemberView> {
    return this.membershipsService.add(company, user, dto);
  }

  @RequirePermissions('company:manage_users')
  @Patch('members/:membershipId')
  updateMember(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('membershipId') membershipId: string,
    @Body() dto: UpdateMemberDto,
  ): Promise<CompanyMemberView> {
    return this.membershipsService.update(company, user, membershipId, dto);
  }

  @RequirePermissions('company:manage_users')
  @Delete('members/:membershipId')
  @HttpCode(HttpStatus.OK)
  removeMember(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('membershipId') membershipId: string,
  ): Promise<void> {
    return this.membershipsService.remove(company, user, membershipId);
  }
}
