import { createParamDecorator, type ExecutionContext, HttpStatus } from '@nestjs/common';

import { AppException, ErrorCode } from '@/common';

import type { AuthzContext, CompanyContext, RequestWithAuthz } from '../authz.types';
import type { Permission } from '../permissions';

const NO_COMPANY_CONTEXT_MESSAGE = 'A company must be selected for this request.';

function readAuthz(context: ExecutionContext): AuthzContext | undefined {
  return context.switchToHttp().getRequest<RequestWithAuthz>().authz;
}

/**
 * Injects the VERIFIED company context.
 *
 * A handler receiving one of these has already been through
 * CompanyContextGuard, so `company.id` is safe to use directly as a query
 * filter — that is the whole contract that keeps tenant isolation from
 * depending on each service remembering to check.
 *
 * Throws rather than returning `undefined` when no company was resolved: the
 * parameter is typed as always present, and a silent `undefined` behind that
 * type is how a query ends up unscoped.
 */
export const CurrentCompany = createParamDecorator(
  (_data: unknown, context: ExecutionContext): CompanyContext => {
    const company = readAuthz(context)?.company;

    if (company === undefined) {
      throw new AppException(
        ErrorCode.COMPANY_ACCESS_DENIED,
        NO_COMPANY_CONTEXT_MESSAGE,
        HttpStatus.FORBIDDEN,
      );
    }

    return company;
  },
);

/**
 * Injects the company context if one was resolved, `undefined` otherwise.
 *
 * For the handful of routes that work with or without a company — `/auth/me` is
 * the real one, since it must answer for a user who has just registered and
 * belongs to nowhere yet. Company-scoped routes should use `@CurrentCompany()`
 * so a missing context is an error rather than a silent `undefined`.
 */
export const CurrentCompanyOptional = createParamDecorator(
  (_data: unknown, context: ExecutionContext): CompanyContext | undefined =>
    readAuthz(context)?.company,
);

/**
 * Injects the caller's resolved permissions.
 *
 * For the rare handler whose SHAPE depends on authority — the member list
 * showing management affordances, say — rather than whether it may run at all.
 * Gating a whole route stays declarative via `@RequirePermissions`.
 */
export const CurrentPermissions = createParamDecorator(
  (_data: unknown, context: ExecutionContext): ReadonlySet<Permission> =>
    readAuthz(context)?.permissions ?? new Set<Permission>(),
);
