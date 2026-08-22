import { type CustomDecorator, SetMetadata } from '@nestjs/common';

import type { Permission } from '../permissions';

export const REQUIRED_PERMISSIONS_KEY = 'authz:requiredPermissions';

/**
 * Declares what a route needs. The whole point of the authorisation layer is
 * that this is the only thing a controller says about access:
 *
 *   @RequirePermissions('company:manage_users')
 *   @Patch(':id/members/:memberId')
 *   updateMember(...) { ... }
 *
 * rather than an `if (user.role === 'ADMIN')` buried in the method. Which roles
 * satisfy it is decided once, in `permissions.ts`.
 *
 * ALL listed permissions are required, not any — the strict reading, so adding
 * one to an existing route can only ever narrow access.
 */
export const RequirePermissions = (...permissions: readonly Permission[]): CustomDecorator<string> =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, permissions);
