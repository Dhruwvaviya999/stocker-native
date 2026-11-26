import type { GlobalRole } from '../enums/global-role.enum';
import type { UserDocument } from '../schemas/user.schema';

/**
 * The ONLY representation of a user that ever reaches a client.
 *
 * Type-only, like the other outbound shapes in this codebase: it carries no
 * class-validator decorators because nothing inbound is validated against it,
 * and the mobile client mirrors these five fields verbatim. Adding a field here
 * publishes it — `passwordHash`, refresh-token material and internal timestamps
 * are absent on purpose.
 *
 * Note what is NOT here: the user's company role. That is a property of a
 * membership, not of the person, so it travels on the membership shapes in
 * `modules/companies/dto` instead.
 */
export interface AuthUser {
  id: string;
  name: string;
  /** Optional: company users created by an administrator may have none. */
  email: string | null;
  /** Platform authority only. Company authority lives on the membership. */
  globalRole: GlobalRole;
  isActive: boolean;
}

/**
 * Projects a user document onto the wire shape.
 *
 * Written as an explicit field-by-field copy rather than a spread or a `delete`,
 * so a field added to the schema later is invisible to clients until someone
 * deliberately lists it here.
 */
export function toAuthUser(user: UserDocument): AuthUser {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email ?? null,
    globalRole: user.globalRole,
    isActive: user.isActive,
  };
}
