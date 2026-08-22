import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import type { AuthConfig } from '@/config';
import { RefreshToken } from '@/modules/auth/schemas/refresh-token.schema';
import { hashToken, TokenService } from '@/modules/auth/token.service';

/**
 * Unit-level: no database and no HTTP. The refresh-token model is a bare stub
 * because nothing here touches persistence — rotation, replay detection and
 * revocation are proved against a real MongoDB in auth.e2e.spec.ts.
 */
const BASE_AUTH: AuthConfig = {
  accessSecret: 'unit-test-access-secret-0123456789-abcdefgh',
  refreshSecret: 'unit-test-refresh-secret-0123456789-abcdefgh',
  accessTtl: '15m',
  refreshTtl: '30d',
  bcryptRounds: 10,
};

/** A syntactically valid ObjectId, so nothing rejects it before signing. */
const USER_ID = '507f1f77bcf86cd799439011';

const SHA256_HEX_LENGTH = 64;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readNumber(claims: Record<string, unknown>, key: string): number {
  const value = claims[key];
  if (typeof value !== 'number') {
    throw new TypeError(`expected a numeric "${key}" claim`);
  }
  return value;
}

async function createTokenService(auth: AuthConfig): Promise<TokenService> {
  const moduleRef = await Test.createTestingModule({
    // No default key: TokenService passes the secret on every call, and an
    // inherited default could mask a service that forgot to.
    imports: [JwtModule.register({})],
    providers: [
      TokenService,
      { provide: ConfigService, useValue: new ConfigService({ auth }) },
      { provide: getModelToken(RefreshToken.name), useValue: {} },
    ],
  }).compile();

  return moduleRef.get(TokenService);
}

describe('TokenService', () => {
  /** Standalone signer/verifier, never given a default key. */
  const jwt = new JwtService({});

  function claimsOf(token: string, secret: string): Record<string, unknown> {
    const payload: unknown = jwt.verify(token, { secret });
    if (!isRecord(payload)) {
      throw new TypeError('expected a decoded JWT payload object');
    }
    return payload;
  }

  describe('secret separation', () => {
    it('signs access tokens the refresh key cannot verify', async () => {
      const service = await createTokenService(BASE_AUTH);

      const accessToken = await service.signAccessToken(USER_ID);

      expect(() => jwt.verify(accessToken, { secret: BASE_AUTH.accessSecret })).not.toThrow();
      // The point of two keys: an access token must be worthless at the refresh
      // endpoint, so a leaked one cannot be traded up for a long-lived session.
      expect(() => jwt.verify(accessToken, { secret: BASE_AUTH.refreshSecret })).toThrow();
    });

    it('cannot verify a refresh-shaped token with the access key', () => {
      const refreshToken = jwt.sign(
        { sub: USER_ID, jti: 'jti-1', family: 'family-1' },
        { secret: BASE_AUTH.refreshSecret, expiresIn: 60 },
      );

      expect(() => jwt.verify(refreshToken, { secret: BASE_AUTH.refreshSecret })).not.toThrow();
      // …and the reverse: a stolen refresh token cannot authenticate a request.
      expect(() => jwt.verify(refreshToken, { secret: BASE_AUTH.accessSecret })).toThrow();
    });

    it('puts nothing but the subject in an access token', async () => {
      const service = await createTokenService(BASE_AUTH);

      const accessToken = await service.signAccessToken(USER_ID);
      const claims = claimsOf(accessToken, BASE_AUTH.accessSecret);

      // No email, name or role: copied state would go stale until expiry, which
      // is exactly what the per-request user lookup exists to avoid.
      expect(Object.keys(claims).sort()).toEqual(['exp', 'iat', 'sub']);
      expect(claims['sub']).toBe(USER_ID);
    });
  });

  describe('accessTtlSeconds', () => {
    // The client's `expiresIn` is derived from this, so a misparse teaches every
    // client the wrong moment to refresh.
    const cases: ReadonlyArray<readonly [string, number]> = [
      ['15m', 15 * 60],
      ['3600s', 3600],
      ['2h', 2 * 60 * 60],
      ['30d', 30 * 24 * 60 * 60],
      ['1w', 7 * 24 * 60 * 60],
      // A bare number is seconds, matching the JWT_ACCESS_TTL documentation.
      ['45', 45],
      ['900', 900],
    ];

    it.each(cases)('parses %s as %i seconds', async (accessTtl, expected) => {
      const service = await createTokenService({ ...BASE_AUTH, accessTtl });

      expect(service.accessTtlSeconds()).toBe(expected);
    });

    it('stamps the parsed lifetime onto the token it signs', async () => {
      const service = await createTokenService({ ...BASE_AUTH, accessTtl: '2h' });

      const accessToken = await service.signAccessToken(USER_ID);
      const claims = claimsOf(accessToken, BASE_AUTH.accessSecret);

      expect(readNumber(claims, 'exp') - readNumber(claims, 'iat')).toBe(
        service.accessTtlSeconds(),
      );
    });

    it('refuses to construct on a malformed TTL rather than failing at login', async () => {
      // A bad duration is a boot-time misconfiguration; surfacing it on the
      // first sign-in instead would hide it until users are already affected.
      await expect(createTokenService({ ...BASE_AUTH, accessTtl: 'fifteen' })).rejects.toThrow();
      await expect(createTokenService({ ...BASE_AUTH, accessTtl: '0' })).rejects.toThrow();
    });
  });

  describe('hashToken', () => {
    it('is the only form of a refresh token that is ever persisted', () => {
      const digest = hashToken('a-refresh-token');

      expect(digest).toHaveLength(SHA256_HEX_LENGTH);
      expect(digest).toMatch(/^[0-9a-f]+$/);
      expect(digest).not.toContain('a-refresh-token');
    });

    it('is deterministic per token and distinct across tokens', () => {
      expect(hashToken('token-a')).toBe(hashToken('token-a'));
      expect(hashToken('token-a')).not.toBe(hashToken('token-b'));
    });
  });
});
