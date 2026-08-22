/**
 * COMPANY-level authority, stored on the membership that joins a user to a
 * company. One person can hold ADMIN in one company and STAFF in another; that
 * is exactly why this lives on the membership and not on the user.
 *
 * SUPER_ADMIN is deliberately absent. It is a platform role (see
 * {@link GlobalRole}), and offering it here would let a company administrator
 * mint platform operators by editing a member's role.
 *
 * Values are part of the public wire contract. Never rename a member; only add.
 */
export enum CompanyRole {
  /** Full company administration, including managing members. */
  ADMIN = 'ADMIN',
  /** Day-to-day operational management. Cannot administer the company itself. */
  MANAGER = 'MANAGER',
  /** Performs assigned operational tasks. */
  STAFF = 'STAFF',
}

/**
 * Ranked least to most privileged.
 *
 * Exists for the one authorisation question permissions cannot answer on their
 * own: `company:manage_users` says an actor may edit memberships, but not which
 * roles they may hand out. That is a comparison between two roles, so it needs
 * an ordering.
 */
export const COMPANY_ROLE_RANK: Readonly<Record<CompanyRole, number>> = {
  [CompanyRole.STAFF]: 1,
  [CompanyRole.MANAGER]: 2,
  [CompanyRole.ADMIN]: 3,
};

/** The role a member receives when none is specified. Least privileged. */
export const DEFAULT_COMPANY_ROLE: CompanyRole = CompanyRole.STAFF;

/**
 * Whether `actor` may grant `role` to somebody.
 *
 * Greater-OR-EQUAL, deliberately: an ADMIN must be able to appoint a second
 * ADMIN, or a company would be left with exactly one forever and no way to
 * cover their absence. What it forbids is granting a role above your own —
 * privilege escalation by way of the member editor.
 */
export function canGrantRole(actor: CompanyRole, role: CompanyRole): boolean {
  return COMPANY_ROLE_RANK[actor] >= COMPANY_ROLE_RANK[role];
}
