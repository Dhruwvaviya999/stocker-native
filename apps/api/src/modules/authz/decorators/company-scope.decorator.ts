import { type CustomDecorator, SetMetadata } from '@nestjs/common';

export const COMPANY_PARAM_KEY = 'authz:companyParam';

/**
 * Tells CompanyContextGuard to take the company from a ROUTE PARAMETER rather
 * than the `X-Company-Id` header.
 *
 * Two kinds of route need a company, and they name it differently:
 *
 *   /companies/:id/members    the company is in the path  -> @CompanyFromParam('id')
 *   /products                 the company is not in the path -> X-Company-Id header
 *
 * Making the source explicit per route is what stops the guard from guessing.
 * A route that guessed wrong would either verify the wrong company or, worse,
 * verify one company and let the controller read another.
 *
 * Either way the identifier is only ever a *claim*. The guard verifies
 * membership before it becomes a context, so a path parameter is no more
 * trusted than a header.
 */
export const CompanyFromParam = (param: string): CustomDecorator<string> =>
  SetMetadata(COMPANY_PARAM_KEY, param);
