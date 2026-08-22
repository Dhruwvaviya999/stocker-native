/**
 * PLATFORM-level authority, stored on the user and independent of any company.
 *
 * This is deliberately NOT the same axis as {@link CompanyRole}. Phase 2 kept a
 * single `role` on the user carrying all four values, which stops working the
 * moment one person can belong to two companies with different authority in
 * each — the field would have to mean "their role", which is a question with no
 * single answer.
 *
 * So the two are separated:
 *
 *   User.globalRole      — what you are on the platform (this enum)
 *   CompanyMembership.role — what you are inside one company (CompanyRole)
 *
 * A SUPER_ADMIN is a platform operator, not a member of every company. What
 * that actually permits is spelled out in `authz/permissions.ts`; it is never
 * a blanket bypass of membership checks.
 *
 * Values are part of the public wire contract — the mobile client narrows on
 * these exact strings. Never rename a member; only add.
 */
export enum GlobalRole {
  /** Platform operator. Creates companies and bootstraps their first admin. */
  SUPER_ADMIN = 'SUPER_ADMIN',
  /** Everyone else. Authority comes entirely from company memberships. */
  MEMBER = 'MEMBER',
}

/**
 * The global role every publicly registered account receives.
 *
 * Public registration is reachable by anyone who can reach the API, so an
 * account must never be able to grant itself platform authority at the moment
 * it is created. RegisterDto has no `globalRole` property at all, and the
 * service reads this constant rather than the request — elevation is not
 * expressible through the public surface.
 *
 * Annotated as `GlobalRole` rather than left as the literal so a consumer
 * holding this value can still be compared against the other member.
 */
export const DEFAULT_GLOBAL_ROLE: GlobalRole = GlobalRole.MEMBER;
