import { createParamDecorator, type ExecutionContext, HttpStatus } from '@nestjs/common';

import { AppException, ErrorCode } from '@/common';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';

const UNAUTHORIZED_MESSAGE = 'Authentication required.';

/** Only the shape this decorator reads; the guard puts it there. */
interface RequestWithUser {
  user?: AuthUser;
}

/**
 * Injects the authenticated user — the exact object `JwtStrategy.validate`
 * returned, so it is already the safe `AuthUser` shape.
 *
 * Throws rather than returning `undefined` if it is used on a `@Public()` route:
 * the parameter is typed as always present, and a silent `undefined` behind that
 * type is how a handler ends up trusting a user that is not there.
 */
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthUser => {
    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const user = request.user;

    if (user === undefined) {
      throw new AppException(
        ErrorCode.AUTH_UNAUTHORIZED,
        UNAUTHORIZED_MESSAGE,
        HttpStatus.UNAUTHORIZED,
      );
    }

    return user;
  },
);
