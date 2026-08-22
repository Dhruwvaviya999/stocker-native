import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';

import { AppException, ErrorCode } from '@/common';
import type { AppConfig } from '@/config';
import { type AuthUser, toAuthUser } from '@/modules/users/dto/auth-user.dto';
import { UsersService } from '@/modules/users/users.service';

const UNAUTHORIZED_MESSAGE = 'Authentication required.';
const ACCOUNT_DISABLED_MESSAGE = 'This account has been disabled.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readSubject(payload: unknown): string | null {
  if (!isRecord(payload)) {
    return null;
  }
  const sub = payload['sub'];
  return typeof sub === 'string' && sub.length > 0 ? sub : null;
}

/**
 * Validates the Bearer access token and resolves it to the request user.
 *
 * `secretOrKey` is the ACCESS secret only, so a refresh token — signed with the
 * other key — can never authenticate a request.
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    configService: ConfigService,
    private readonly usersService: UsersService,
  ) {
    const auth = configService.getOrThrow<AppConfig['auth']>('auth');
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      // Expiry is enforced here rather than by us, so a lapsed token never
      // reaches `validate` and surfaces as AUTH_TOKEN_EXPIRED in the guard.
      ignoreExpiration: false,
      secretOrKey: auth.accessSecret,
    });
  }

  /**
   * Loads the user on EVERY authenticated request. That is a deliberate trade:
   * one indexed lookup per call buys immediate effect for deactivation and role
   * changes, instead of leaving a revoked account working until its access token
   * expires. It is also why the token payload carries nothing but `sub` — there
   * is no copied state to go stale.
   */
  override async validate(payload: unknown): Promise<AuthUser> {
    const userId = readSubject(payload);
    if (userId === null) {
      throw new AppException(
        ErrorCode.AUTH_UNAUTHORIZED,
        UNAUTHORIZED_MESSAGE,
        HttpStatus.UNAUTHORIZED,
      );
    }

    const user = await this.usersService.findById(userId);
    if (user === null) {
      throw new AppException(
        ErrorCode.AUTH_UNAUTHORIZED,
        UNAUTHORIZED_MESSAGE,
        HttpStatus.UNAUTHORIZED,
      );
    }
    if (!user.isActive) {
      throw new AppException(
        ErrorCode.AUTH_ACCOUNT_DISABLED,
        ACCOUNT_DISABLED_MESSAGE,
        HttpStatus.FORBIDDEN,
      );
    }

    // Returning the mapped shape means `request.user` can never carry
    // `passwordHash` or any other field the wire contract excludes.
    return toAuthUser(user);
  }
}
