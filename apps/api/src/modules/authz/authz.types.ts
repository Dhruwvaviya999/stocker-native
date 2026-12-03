import type { CompanyRole } from '@/modules/companies/enums/company-role.enum';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';

import type { Permission } from './permissions';

/**
 * The company a request is acting on, once the server has verified the caller
 * is entitled to act on it.
 *
 * Reaching a controller with one of these in hand is the proof that
 * CompanyContextGuard ran and said yes. Services therefore scope their queries
 * to `context.id` and never to an identifier taken from the request body.
 */
export interface CompanyContext {
  /** The company's ObjectId as a string. THE value every tenant-scoped query filters on. */
  id: string;
  /** Display only, e.g. "STEP". Never filter on it. */
  code: string;
  name: string;
  /**
   * The caller's active membership in this company.
   *
   * `undefined` in exactly one case: a SUPER_ADMIN acting on a company they do
   * not belong to, under the narrow grant in SUPER_ADMIN_COMPANY_PERMISSIONS.
   * Anything that must not happen without real membership should check this.
   */
  membership?: {
    id: string;
    role: CompanyRole;
  };
}

/**
 * Everything the authorisation layer resolved for one request.
 *
 * Attached to the Express request by the guards and read back through the
 * `@CurrentUser()`, `@CurrentCompany()` and `@CurrentPermissions()` decorators,
 * so a controller never pokes at the raw request object.
 */
export interface AuthzContext {
  user: AuthUser;
  company?: CompanyContext;
  /** Resolved per request from the database — never carried in the JWT. */
  permissions: ReadonlySet<Permission>;
}

/** The request shape the guards read and write. */
export interface RequestWithAuthz {
  user?: AuthUser;
  authz?: AuthzContext;
  params?: Record<string, string>;
  headers: Record<string, string | string[] | undefined>;
}

/** Header carrying the company a request acts on, for routes with no company in the path. */
export const COMPANY_ID_HEADER = 'x-company-id';
