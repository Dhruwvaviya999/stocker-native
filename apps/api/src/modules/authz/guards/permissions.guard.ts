import { type CanActivate, type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { AppException, ErrorCode } from '@/common';
import { IS_PUBLIC_KEY } from '@/modules/auth/decorators/public.decorator';

import type { RequestWithAuthz } from '../authz.types';
import { REQUIRED_PERMISSIONS_KEY } from '../decorators/require-permissions.decorator';
import { hasAllPermissions, type Permission } from '../permissions';

/**
 * Deliberately says nothing about WHICH permission was missing. Naming it would
 * describe the authorisation model to someone probing for a way around it, and
 * a caller who lacks it cannot act on the answer anyway.
 */
const PERMISSION_DENIED_MESSAGE = 'You do not have permission to perform this action.';

/**
 * Enforces `@RequirePermissions(...)` against the permissions
 * CompanyContextGuard resolved for this request.
 *
 * Runs LAST of the three global guards, and that order is the design:
 *
 *   JwtAuthGuard        who is calling
 *   CompanyContextGuard which company, and what may they do in it
 *   PermissionsGuard    is that enough for this route
 *
 * Because the permission set is computed per request from the membership in the
 * database, a demotion or a revoked membership takes effect on the caller's very
 * next request — there is nothing cached in a token to go stale.
 *
 * Note the interaction that makes company-scoped routes safe by construction: a
 * company-scoped permission can only be granted by a membership, and a
 * membership is only consulted when a company context was resolved. So a route
 * requiring `company:read` is unreachable without a verified company, with no
 * extra check needed here.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic === true) {
      return true;
    }

    const required = this.reflector.getAllAndOverride<readonly Permission[] | undefined>(
      REQUIRED_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );

    // A route that declares nothing needs authentication only — `/auth/me` and
    // `/auth/logout` are the real cases. Authentication is still enforced,
    // because JwtAuthGuard already ran.
    if (required === undefined || required.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<RequestWithAuthz>();
    const granted = request.authz?.permissions;

    if (granted === undefined || !hasAllPermissions(granted, required)) {
      throw new AppException(
        ErrorCode.PERMISSION_DENIED,
        PERMISSION_DENIED_MESSAGE,
        HttpStatus.FORBIDDEN,
      );
    }

    return true;
  }
}
