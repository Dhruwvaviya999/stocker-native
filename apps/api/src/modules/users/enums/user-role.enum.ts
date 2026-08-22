/**
 * Account authority levels.
 *
 * The values are part of the public wire contract — the mobile client narrows on
 * these exact strings — so each member spells its value out instead of relying on
 * the key. Never rename a member; only add.
 */
export enum UserRole {
  SUPER_ADMIN = 'SUPER_ADMIN',
  ADMIN = 'ADMIN',
  MANAGER = 'MANAGER',
  STAFF = 'STAFF',
}

/**
 * The role every publicly registered account receives, regardless of what the
 * registration request body says.
 *
 * STAFF is the least-privileged role, and public registration is reachable by
 * anyone who can reach the API: an account must never be able to grant itself
 * authority at the moment it is created. Elevation is therefore not expressible
 * through the public surface at all — Phase 3 introduces promotion through an
 * admin-only path, which is the only place a higher role can be assigned.
 *
 * Annotated as `UserRole` rather than left as the `UserRole.STAFF` literal so a
 * consumer holding this value can still be reassigned another role.
 */
export const DEFAULT_PUBLIC_ROLE: UserRole = UserRole.STAFF;
