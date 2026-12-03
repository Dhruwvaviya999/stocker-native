import type { Permission } from '@/modules/authz/permissions';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';

import type { CompanyRole } from '../enums/company-role.enum';
import type { CompanyMembershipDocument } from '../schemas/company-membership.schema';
import type { CompanyDocument } from '../schemas/company.schema';

/**
 * Outbound shapes for the companies module.
 *
 * Type-only, and every projection below is an explicit field-by-field copy
 * rather than a spread. A field added to a schema later is therefore invisible
 * to clients until somebody deliberately lists it here — which is what keeps a
 * future internal column from being published by accident.
 */

export interface CompanyView {
  id: string;
  name: string;
  /** Uppercase, e.g. "STEP". Display and login only; never a foreign key. */
  code: string;
  isActive: boolean;
}

/** A company plus what the caller is inside it. The shape `/auth/me` returns. */
export interface CompanyMembershipView {
  company: CompanyView;
  membershipId: string;
  role: CompanyRole;
  /** The caller's login name in this company, e.g. `admin01`. */
  username: string;
  isActive: boolean;
}

/**
 * One row of a company's member list.
 *
 * Carries the member's name and email because an administrator managing access
 * needs to tell people apart. It does NOT carry their global role: whether
 * somebody is a platform operator is nobody's business inside a tenant.
 */
export interface CompanyMemberView {
  id: string;
  /** Generated at creation, e.g. `staff02`. What the member types at login. */
  username: string;
  user: {
    id: string;
    name: string;
    email: string | null;
  };
  role: CompanyRole;
  isActive: boolean;
  createdAt: string;
}

/**
 * The `/auth/me` payload.
 *
 * Designed rather than dumped: the client needs to know who it is, which
 * companies it may enter, and what it may do in the one it has selected. It
 * does not need the membership documents, the company timestamps, or anything
 * about other users.
 *
 * `permissions` is sent so the UI can hide actions that would be refused. It is
 * a convenience for rendering and NEVER an authorisation decision — the server
 * recomputes the same set on every request and is the only thing that enforces
 * it.
 */
export interface CurrentUserView {
  user: AuthUser;
  /** Every company the caller has an ACTIVE membership in. May be empty. */
  companies: CompanyMembershipView[];
  /** The company resolved from this request's context, if one was supplied. */
  activeCompany: CompanyMembershipView | null;
  /** Effective permissions for THIS request, including its company context. */
  permissions: Permission[];
}

export function toCompanyView(company: CompanyDocument): CompanyView {
  return {
    id: company._id.toString(),
    name: company.name,
    code: company.code,
    isActive: company.isActive,
  };
}

/**
 * Projects a membership whose `company` has been populated.
 *
 * Takes the company document separately rather than reading it off the
 * membership, so the caller has to have actually loaded it — a populated field
 * that silently arrives as an ObjectId is how `[object Object]` reaches a UI.
 */
export function toCompanyMembershipView(
  membership: CompanyMembershipDocument,
  company: CompanyDocument,
): CompanyMembershipView {
  return {
    company: toCompanyView(company),
    membershipId: membership._id.toString(),
    role: membership.role,
    username: membership.username,
    isActive: membership.isActive,
  };
}

export interface MemberUserFields {
  id: string;
  name: string;
  email: string | null;
}

/** What `POST /companies` returns: the new company and its first administrator. */
export interface CreatedCompanyView {
  company: CompanyView;
  admin: CompanyMemberView;
}

export function toCompanyMemberView(
  membership: CompanyMembershipDocument,
  user: MemberUserFields,
): CompanyMemberView {
  return {
    id: membership._id.toString(),
    username: membership.username,
    user: { id: user.id, name: user.name, email: user.email },
    role: membership.role,
    isActive: membership.isActive,
    createdAt: membership.createdAt.toISOString(),
  };
}
