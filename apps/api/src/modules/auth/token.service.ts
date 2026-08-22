import { createHash, randomUUID } from 'node:crypto';

import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { AppException, ErrorCode } from '@/common';
import type { AppConfig, AuthConfig } from '@/config';

import { RefreshToken, type RefreshTokenDocument } from './schemas/refresh-token.schema';

const MILLISECONDS_PER_SECOND = 1000;

/** `15m`, `30d`, `604800` — a positive integer with an optional unit suffix. */
const TTL_PATTERN = /^(\d+)\s*([smhdw])?$/i;

const SECONDS_PER_UNIT = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 } as const;
type TtlUnit = keyof typeof SECONDS_PER_UNIT;

const REFRESH_INVALID_MESSAGE = 'Your session is no longer valid. Please sign in again.';

/** Access-token claims. Nothing but the subject — see `signAccessToken`. */
interface AccessTokenPayload {
  sub: string;
}

interface RefreshTokenPayload {
  sub: string;
  jti: string;
  family: string;
}

export interface IssuedRefreshToken {
  token: string;
  expiresAt: Date;
  family: string;
  jti: string;
}

export interface RotatedRefreshToken {
  userId: string;
  token: string;
  expiresAt: Date;
}

function isTtlUnit(value: string): value is TtlUnit {
  return value in SECONDS_PER_UNIT;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isRefreshTokenPayload(value: unknown): value is RefreshTokenPayload {
  return (
    isRecord(value) &&
    typeof value['sub'] === 'string' &&
    typeof value['jti'] === 'string' &&
    typeof value['family'] === 'string'
  );
}

/**
 * Converts a jsonwebtoken duration string to whole seconds. Signing with a
 * number rather than the raw string keeps `expiresIn` and the `expiresAt` we
 * persist derived from one calculation, so a row can never outlive its token.
 */
function parseTtlSeconds(ttl: string, label: string): number {
  const match = TTL_PATTERN.exec(ttl.trim());
  const rawUnit = match?.[2]?.toLowerCase() ?? 's';

  if (match === null || !isTtlUnit(rawUnit)) {
    // Thrown during module construction, so a bad TTL fails the boot rather
    // than the first login.
    throw new Error(`Invalid ${label} value "${ttl}". Expected e.g. "900", "15m", "30d".`);
  }

  const amount = Number(match[1]);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error(`Invalid ${label} value "${ttl}". Expected a positive duration.`);
  }

  return amount * SECONDS_PER_UNIT[rawUnit];
}

/** SHA-256 hex digest. Only this value is ever persisted or compared. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function refreshInvalid(): AppException {
  return new AppException(
    ErrorCode.AUTH_REFRESH_INVALID,
    REFRESH_INVALID_MESSAGE,
    HttpStatus.UNAUTHORIZED,
  );
}

/**
 * Owns every token concern: signing, verification, persistence and rotation.
 *
 * SECURITY: no method here ever logs a token or embeds one in an error message.
 * Access and refresh tokens are signed with different secrets, passed per call
 * rather than baked into JwtModule, so neither type can be verified with the
 * other's key even by mistake.
 */
@Injectable()
export class TokenService {
  private readonly auth: AuthConfig;
  private readonly accessTtl: number;
  private readonly refreshTtl: number;

  constructor(
    private readonly jwtService: JwtService,
    @InjectModel(RefreshToken.name)
    private readonly refreshTokenModel: Model<RefreshTokenDocument>,
    configService: ConfigService,
  ) {
    this.auth = configService.getOrThrow<AppConfig['auth']>('auth');
    this.accessTtl = parseTtlSeconds(this.auth.accessTtl, 'JWT_ACCESS_TTL');
    this.refreshTtl = parseTtlSeconds(this.auth.refreshTtl, 'JWT_REFRESH_TTL');
  }

  /** Access-token lifetime in seconds, for the client's `expiresIn`. */
  accessTtlSeconds(): number {
    return this.accessTtl;
  }

  /**
   * The payload carries the user id and standard claims only — no email, name or
   * role. Anything copied into the token would go stale until it expired; the
   * JwtStrategy reloads the user per request instead, so a deactivation or a
   * role change takes effect on the very next call.
   */
  signAccessToken(userId: string): Promise<string> {
    const payload: AccessTokenPayload = { sub: userId };
    return this.jwtService.signAsync(payload, {
      secret: this.auth.accessSecret,
      expiresIn: this.accessTtl,
    });
  }

  /**
   * Signs a refresh token and stores its digest. Omit `family` for a fresh login;
   * pass the existing family when rotating so the lineage stays linked.
   */
  async issueRefreshToken(userId: string, family?: string): Promise<IssuedRefreshToken> {
    const jti = randomUUID();
    const tokenFamily = family ?? randomUUID();
    const payload: RefreshTokenPayload = { sub: userId, jti, family: tokenFamily };

    const token = await this.jwtService.signAsync(payload, {
      secret: this.auth.refreshSecret,
      expiresIn: this.refreshTtl,
    });
    const expiresAt = new Date(Date.now() + this.refreshTtl * MILLISECONDS_PER_SECOND);

    await this.refreshTokenModel.create({
      user: new Types.ObjectId(userId),
      tokenHash: hashToken(token),
      jti,
      family: tokenFamily,
      expiresAt,
    });

    return { token, expiresAt, family: tokenFamily, jti };
  }

  /**
   * Exchanges a refresh token for its successor.
   *
   * The signature is verified first so a forged or expired token is rejected
   * without touching the database. The revocation itself is a single conditional
   * update: two requests racing with the same token cannot both win, and the
   * loser is treated as a replay.
   */
  async rotate(rawToken: string): Promise<RotatedRefreshToken> {
    const payload = await this.verifyRefreshToken(rawToken);
    const tokenHash = hashToken(rawToken);

    const rotated = await this.refreshTokenModel
      .findOneAndUpdate(
        // `revokedAt: null` also matches documents where the field is absent.
        { tokenHash, revokedAt: null },
        { $set: { revokedAt: new Date() } },
        { returnDocument: 'after' },
      )
      .exec();

    if (rotated === null) {
      await this.handleRotationMiss(tokenHash);
      throw refreshInvalid();
    }

    const userId = rotated.user.toString();
    if (payload.sub !== userId) {
      // The digest is keyed to this exact token, so the claim and the row must
      // agree; a mismatch means tampering or corruption, never normal use.
      throw refreshInvalid();
    }

    const issued = await this.issueRefreshToken(userId, rotated.family);
    await this.refreshTokenModel
      .updateOne({ _id: rotated._id }, { $set: { replacedBy: hashToken(issued.token) } })
      .exec();

    return { userId, token: issued.token, expiresAt: issued.expiresAt };
  }

  /**
   * Idempotent. A token that is unknown, already revoked or expired is not an
   * error: signing out must always succeed, and the raw value is only ever
   * hashed, so an arbitrary string simply matches nothing.
   */
  async revoke(rawToken: string): Promise<void> {
    await this.refreshTokenModel
      .updateOne(
        { tokenHash: hashToken(rawToken), revokedAt: null },
        { $set: { revokedAt: new Date() } },
      )
      .exec();
  }

  /** Signs a user out of every device. */
  async revokeAllForUser(userId: string): Promise<void> {
    if (!Types.ObjectId.isValid(userId)) {
      return;
    }
    await this.refreshTokenModel
      .updateMany(
        { user: new Types.ObjectId(userId), revokedAt: null },
        { $set: { revokedAt: new Date() } },
      )
      .exec();
  }

  /**
   * A verified token that did not match a live row is either unknown (nothing to
   * do) or a replay of one already rotated. A replay means the token leaked, and
   * the holder of the leaked copy may have rotated it themselves — so the whole
   * lineage issued from that login is burned, forcing a real sign-in.
   */
  private async handleRotationMiss(tokenHash: string): Promise<void> {
    const replayed = await this.refreshTokenModel.findOne({ tokenHash }).exec();
    if (replayed !== null) {
      await this.revokeFamily(replayed.family);
    }
  }

  private async revokeFamily(family: string): Promise<void> {
    await this.refreshTokenModel
      .updateMany({ family, revokedAt: null }, { $set: { revokedAt: new Date() } })
      .exec();
  }

  /**
   * jsonwebtoken signals every failure by throwing — `TokenExpiredError` for a
   * lapsed token, `JsonWebTokenError` for a bad signature or malformed input.
   * All of them collapse to one client-facing code: the remedy is identical, and
   * distinguishing them would tell an attacker whether a forged token was merely
   * stale. Nothing from the library is allowed to escape, and no message repeats
   * the token.
   */
  private async verifyRefreshToken(rawToken: string): Promise<RefreshTokenPayload> {
    let payload: unknown;
    try {
      payload = await this.jwtService.verifyAsync<Record<string, unknown>>(rawToken, {
        secret: this.auth.refreshSecret,
      });
    } catch {
      throw refreshInvalid();
    }

    if (!isRefreshTokenPayload(payload)) {
      throw refreshInvalid();
    }
    return payload;
  }
}
