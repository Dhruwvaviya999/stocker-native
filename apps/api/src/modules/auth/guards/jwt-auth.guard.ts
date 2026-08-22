import { type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import type { Observable } from 'rxjs';

import { AppException, ErrorCode } from '@/common';

import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

/** passport-jwt surfaces a lapsed token as an `info` object with this name. */
const TOKEN_EXPIRED_ERROR_NAME = 'TokenExpiredError';

const TOKEN_EXPIRED_MESSAGE = 'Your session has expired.';
const UNAUTHORIZED_MESSAGE = 'Authentication required.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isTokenExpiredInfo(info: unknown): boolean {
  return isRecord(info) && info['name'] === TOKEN_EXPIRED_ERROR_NAME;
}

/**
 * Registered as an APP_GUARD, so every route is authenticated unless it carries
 * `@Public()`. Defaulting to protected means a new endpoint is closed until
 * someone deliberately opens it.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  override canActivate(
    context: ExecutionContext,
  ): boolean | Promise<boolean> | Observable<boolean> {
    // getAllAndOverride so a `@Public()` handler wins over its controller and
    // vice versa, rather than merging the two.
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic === true) {
      return true;
    }

    return super.canActivate(context);
  }

  /**
   * Turns passport's `(err, user, info)` triple into our error contract.
   *
   * The two 401 codes are not interchangeable: the mobile client refreshes on
   * AUTH_TOKEN_EXPIRED and signs the user out on AUTH_UNAUTHORIZED. Collapsing
   * them would either strand a user with a perfectly refreshable session or
   * spin a client retrying a token that will never work.
   */
  override handleRequest<TUser = unknown>(err: unknown, user: unknown, info: unknown): TUser {
    // The strategy already decided (a disabled account, for instance); its
    // exception is more specific than anything we could infer here.
    if (err instanceof AppException) {
      throw err;
    }
    // Anything else thrown inside the strategy is a genuine fault — let the
    // global filter log it and answer 500 rather than mislabelling it a 401.
    if (err instanceof Error) {
      throw err;
    }

    if (user === undefined || user === null || user === false) {
      throw isTokenExpiredInfo(info)
        ? new AppException(
            ErrorCode.AUTH_TOKEN_EXPIRED,
            TOKEN_EXPIRED_MESSAGE,
            HttpStatus.UNAUTHORIZED,
          )
        : new AppException(
            ErrorCode.AUTH_UNAUTHORIZED,
            UNAUTHORIZED_MESSAGE,
            HttpStatus.UNAUTHORIZED,
          );
    }

    // The base signature is generic over the caller's expected user type; the
    // value itself is whatever `JwtStrategy.validate` returned, i.e. an AuthUser.
    return user as TUser;
  }
}
