import { type CanActivate, type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { AppException, ErrorCode } from '@/common';
import { IS_PUBLIC_KEY } from '@/modules/auth/decorators/public.decorator';
import {
  Company,
  type CompanyDocument,
} from '@/modules/companies/schemas/company.schema';
import {
  CompanyMembership,
  type CompanyMembershipDocument,
} from '@/modules/companies/schemas/company-membership.schema';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';
import { GlobalRole } from '@/modules/users/enums/global-role.enum';

import type { AuthzContext, CompanyContext, RequestWithAuthz } from '../authz.types';
import { COMPANY_ID_HEADER } from '../authz.types';
import { COMPANY_PARAM_KEY } from '../decorators/company-scope.decorator';
import { resolvePermissions } from '../permissions';

/**
 * Identical for an unknown company, a real company the caller has nothing to do
 * with, and a malformed id. See the note on ErrorCode.COMPANY_ACCESS_DENIED.
 */
const ACCESS_DENIED_MESSAGE = 'You do not have access to this company.';
const COMPANY_INACTIVE_MESSAGE = 'This company has been deactivated.';
const MEMBERSHIP_INACTIVE_MESSAGE = 'Your access to this company has been revoked.';

function accessDenied(): AppException {
  return new AppException(
    ErrorCode.COMPANY_ACCESS_DENIED,
    ACCESS_DENIED_MESSAGE,
    HttpStatus.FORBIDDEN,
  );
}

function readHeader(request: RequestWithAuthz, name: string): string | undefined {
  const raw = request.headers[name];
  if (typeof raw === 'string') {
    return raw.trim() === '' ? undefined : raw.trim();
  }
  // Express collapses repeats into an array; a company id is single-valued, so
  // a repeated header is a malformed request rather than something to guess at.
  return undefined;
}

/**
 * Turns a claimed company id into a VERIFIED company context, and computes the
 * caller's permissions for this request.
 *
 * This guard is the tenant boundary. Everything downstream — services,
 * controllers, future inventory modules — trusts `request.authz.company.id`
 * precisely because nothing reaches a controller without passing through here.
 *
 * The verification chain, in order, is:
 *
 *   authenticated user      (JwtAuthGuard already ran)
 *          -> company id claimed by the request (path param or header)
 *          -> company exists
 *          -> company is active
 *          -> caller has a membership in it
 *          -> that membership is active
 *          -> permissions derived from the membership's role
 *
 * A claim that fails any step never becomes a context. The id itself is never
 * trusted — a client may send any company id it likes, and being able to name a
 * company grants nothing.
 */
@Injectable()
export class CompanyContextGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @InjectModel(Company.name)
    private readonly companyModel: Model<CompanyDocument>,
    @InjectModel(CompanyMembership.name)
    private readonly membershipModel: Model<CompanyMembershipDocument>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic === true) {
      return true;
    }

    const request = context.switchToHttp().getRequest<RequestWithAuthz>();
    const user = request.user;
    if (user === undefined) {
      // JwtAuthGuard rejects before this point on a protected route; if we are
      // here without a user the route is misconfigured, and failing closed is
      // the only safe reading.
      throw accessDenied();
    }

    const claimedCompanyId = this.readClaimedCompanyId(context, request);

    const companyContext =
      claimedCompanyId === undefined
        ? undefined
        : await this.resolveCompanyContext(user, claimedCompanyId);

    const authz: AuthzContext = {
      user,
      permissions: resolvePermissions({
        globalRole: user.globalRole,
        companyRole: companyContext?.membership?.role,
        hasCompanyContext: companyContext !== undefined,
      }),
    };
    if (companyContext !== undefined) {
      authz.company = companyContext;
    }

    request.authz = authz;
    return true;
  }

  /**
   * Where this route names its company: a path parameter when the controller
   * says so with `@CompanyFromParam`, the `X-Company-Id` header otherwise.
   *
   * Absent is legitimate — `/auth/me` and the platform company list are not
   * company-scoped. Such a request simply gets no company context, and any
   * company-scoped permission is then unreachable, so PermissionsGuard refuses
   * the route on its own.
   */
  private readClaimedCompanyId(
    context: ExecutionContext,
    request: RequestWithAuthz,
  ): string | undefined {
    const param = this.reflector.getAllAndOverride<string | undefined>(COMPANY_PARAM_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (param !== undefined) {
      const value = request.params?.[param];
      return value === undefined || value.trim() === '' ? undefined : value.trim();
    }

    return readHeader(request, COMPANY_ID_HEADER);
  }

  private async resolveCompanyContext(
    user: AuthUser,
    claimedCompanyId: string,
  ): Promise<CompanyContext> {
    // A malformed id answers exactly like a well-formed one for a company the
    // caller cannot see, so probing with garbage reveals nothing.
    if (!Types.ObjectId.isValid(claimedCompanyId)) {
      throw accessDenied();
    }

    const company = await this.companyModel.findById(claimedCompanyId).exec();
    if (company === null) {
      throw accessDenied();
    }

    const membership = await this.membershipModel
      .findOne({ user: new Types.ObjectId(user.id), company: company._id })
      .exec();

    const isSuperAdmin = user.globalRole === GlobalRole.SUPER_ADMIN;

    // Checked BEFORE the inactive-company check: someone with no standing here
    // must not learn that the company exists at all, let alone its state.
    if (membership === null && !isSuperAdmin) {
      throw accessDenied();
    }

    if (!company.isActive) {
      throw new AppException(
        ErrorCode.COMPANY_INACTIVE,
        COMPANY_INACTIVE_MESSAGE,
        HttpStatus.FORBIDDEN,
      );
    }

    if (membership !== null && !membership.isActive) {
      // Safe to be specific: this is the caller's own membership, and telling
      // them their access was revoked is more useful than a blank refusal.
      throw new AppException(
        ErrorCode.MEMBERSHIP_INACTIVE,
        MEMBERSHIP_INACTIVE_MESSAGE,
        HttpStatus.FORBIDDEN,
      );
    }

    const resolved: CompanyContext = {
      id: company._id.toString(),
      slug: company.slug,
      name: company.name,
    };

    if (membership !== null) {
      resolved.membership = { id: membership._id.toString(), role: membership.role };
    }

    return resolved;
  }
}
