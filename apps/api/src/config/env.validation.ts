import { Type, plainToInstance } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  MinLength,
  ValidateIf,
  ValidationError,
  validateSync,
} from 'class-validator';

/** Runtime environments the API recognises. */
export enum Environment {
  Development = 'development',
  Production = 'production',
  Test = 'test',
}

/**
 * Log verbosity floor. Values intentionally match Nest's own `LogLevel`
 * strings so the bootstrap can map them without guessing.
 */
export enum LogLevel {
  Verbose = 'verbose',
  Debug = 'debug',
  Log = 'log',
  Warn = 'warn',
  Error = 'error',
  Fatal = 'fatal',
}

/**
 * Single source of truth for fallbacks. `@nestjs/config` copies the validated
 * result back into `process.env` before the config factory runs, but the
 * factory also applies these itself so it stays correct when used standalone.
 */
export const ENV_DEFAULTS = {
  NODE_ENV: Environment.Development,
  PORT: 3000,
  CORS_ORIGINS: '*',
  API_PREFIX: 'api/v1',
  LOG_LEVEL: LogLevel.Log,
  JWT_ACCESS_TTL: '15m',
  JWT_REFRESH_TTL: '30d',
  BCRYPT_ROUNDS: 12,
  RATE_LIMIT_ENABLED: 'true',
} as const;

export const MIN_PORT = 1;
export const MAX_PORT = 65535;

/**
 * A JWT signing key shorter than this is brute-forceable offline. 32 bytes is
 * the floor for HS256; the .env.example generates 48.
 */
export const MIN_JWT_SECRET_LENGTH = 32;

/**
 * bcrypt cost. 10 is the library default and too cheap for a password store in
 * 2026; above ~14 the login latency becomes user-visible on modest hardware.
 */
export const MIN_BCRYPT_ROUNDS = 10;
export const MAX_BCRYPT_ROUNDS = 15;

/**
 * `15m`, `2h`, `7d`, `3600s`, or a bare number of seconds.
 *
 * Deliberately narrower than jsonwebtoken's own grammar: it must match the
 * suffixes `TokenService` can parse, or a value like `1y` would pass validation
 * here and then throw when the service is constructed.
 */
const JWT_TTL_PATTERN = /^\d+[smhdw]?$/;

/**
 * A wrong connection string is the most common misconfiguration, and Mongoose
 * only surfaces it on the first query. Reject it at boot instead.
 */
const MONGODB_URI_PATTERN = /^mongodb(\+srv)?:\/\/.+/;

/**
 * Cloudinary's own connection string, as its dashboard prints it:
 * `cloudinary://<api_key>:<api_secret>@<cloud_name>`.
 */
export const CLOUDINARY_URL_PATTERN = /^cloudinary:\/\/([^:@\s]+):([^@\s]+)@([A-Za-z0-9_-]+)$/;

export class EnvironmentVariables {
  @IsEnum(Environment, {
    message: `NODE_ENV must be one of: ${Object.values(Environment).join(', ')}`,
  })
  NODE_ENV: Environment = ENV_DEFAULTS.NODE_ENV;

  // @Type keeps the coercion working even if `emitDecoratorMetadata` is off.
  @Type(() => Number)
  @IsInt({ message: 'PORT must be an integer' })
  @Min(MIN_PORT)
  @Max(MAX_PORT)
  PORT: number = ENV_DEFAULTS.PORT;

  @IsString()
  @IsNotEmpty()
  @Matches(MONGODB_URI_PATTERN, {
    message: 'MONGODB_URI must start with "mongodb://" or "mongodb+srv://"',
  })
  MONGODB_URI!: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  MONGODB_DB_NAME?: string;

  @IsString()
  CORS_ORIGINS: string = ENV_DEFAULTS.CORS_ORIGINS;

  @IsString()
  @IsNotEmpty()
  API_PREFIX: string = ENV_DEFAULTS.API_PREFIX;

  @IsEnum(LogLevel, {
    message: `LOG_LEVEL must be one of: ${Object.values(LogLevel).join(', ')}`,
  })
  LOG_LEVEL: LogLevel = ENV_DEFAULTS.LOG_LEVEL;

  @IsString()
  @MinLength(MIN_JWT_SECRET_LENGTH, {
    message: `JWT_ACCESS_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters`,
  })
  JWT_ACCESS_SECRET!: string;

  @IsString()
  @MinLength(MIN_JWT_SECRET_LENGTH, {
    message: `JWT_REFRESH_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters`,
  })
  JWT_REFRESH_SECRET!: string;

  @IsString()
  @Matches(JWT_TTL_PATTERN, {
    message: 'JWT_ACCESS_TTL must be a duration like "15m", "3600s" or a number of seconds',
  })
  JWT_ACCESS_TTL: string = ENV_DEFAULTS.JWT_ACCESS_TTL;

  @IsString()
  @Matches(JWT_TTL_PATTERN, {
    message: 'JWT_REFRESH_TTL must be a duration like "30d", "720h" or a number of seconds',
  })
  JWT_REFRESH_TTL: string = ENV_DEFAULTS.JWT_REFRESH_TTL;

  /**
   * Whether the abuse limiter is active. `'true'` or `'false'`, as a string.
   *
   * Exists for ONE reason: the e2e suites register dozens of accounts from one
   * address, which the registration limit would refuse — a suite that fought
   * the limiter would end up with limits tuned for tests rather than for
   * attackers. The security suite turns it back on and asserts the real
   * behaviour, so the shipped numbers are still exercised.
   *
   * `assertRateLimitingInProduction` below refuses to boot a production process
   * with this switched off, which is what stops a convenience becoming a hole.
   */
  @IsString()
  @Matches(/^(true|false)$/, { message: "RATE_LIMIT_ENABLED must be 'true' or 'false'" })
  RATE_LIMIT_ENABLED: string = ENV_DEFAULTS.RATE_LIMIT_ENABLED;

  /**
   * Product image uploads. Optional: unset (or empty) means uploads are refused
   * with IMAGE_UPLOAD_NOT_CONFIGURED, and everything else works. The secret in
   * it signs upload requests and never leaves the server.
   */
  @ValidateIf((env: EnvironmentVariables) => (env.CLOUDINARY_URL ?? '').trim() !== '')
  @IsString()
  @Matches(CLOUDINARY_URL_PATTERN, {
    message: 'CLOUDINARY_URL must look like "cloudinary://<api_key>:<api_secret>@<cloud_name>"',
  })
  CLOUDINARY_URL?: string;

  @Type(() => Number)
  @IsInt({ message: 'BCRYPT_ROUNDS must be an integer' })
  @Min(MIN_BCRYPT_ROUNDS, {
    message: `BCRYPT_ROUNDS must be at least ${MIN_BCRYPT_ROUNDS} to be a safe cost factor`,
  })
  @Max(MAX_BCRYPT_ROUNDS, {
    message: `BCRYPT_ROUNDS above ${MAX_BCRYPT_ROUNDS} makes login unacceptably slow`,
  })
  BCRYPT_ROUNDS: number = ENV_DEFAULTS.BCRYPT_ROUNDS;
}

/**
 * Reusing one key for both token types means a refresh token would verify as an
 * access token, so a stolen refresh token could be replayed straight at a
 * protected endpoint. Checked separately from the class validators because it
 * is a relationship between two fields, not a property constraint.
 */
/**
 * Production must not run unprotected.
 *
 * The switch exists so the test suites can register freely; a production
 * process with it off would have no brute-force protection at all, and the only
 * evidence would be an environment variable nobody looks at.
 */
function assertRateLimitingInProduction(env: EnvironmentVariables): void {
  if (env.NODE_ENV === Environment.Production && env.RATE_LIMIT_ENABLED === 'false') {
    throw new Error(
      'Environment validation failed — RATE_LIMIT_ENABLED is "false" while NODE_ENV is "production".\n' +
        'The limiter protects sign-in, registration and refresh from brute force. It may only be\n' +
        'disabled outside production.',
    );
  }
}

function assertDistinctJwtSecrets(env: EnvironmentVariables): void {
  if (env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET) {
    throw new Error(
      'Environment validation failed — JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must differ.\n' +
        'Using one key for both means a refresh token also validates as an access token.',
    );
  }
}

/**
 * Flattens validation errors into `name: reason` lines.
 *
 * SECURITY: only `property` and `constraints` are read — never `error.value`.
 * MONGODB_URI routinely embeds a password, so no offending value is ever
 * rendered into an error message or a log line.
 */
function describeErrors(errors: readonly ValidationError[], parent = ''): string[] {
  return errors.flatMap((error) => {
    const path = parent ? `${parent}.${error.property}` : error.property;
    const reasons = Object.values(error.constraints ?? {});
    const nested = describeErrors(error.children ?? [], path);
    const own = reasons.length > 0 ? [`  - ${path}: ${reasons.join('; ')}`] : [];
    return own.length === 0 && nested.length === 0
      ? [`  - ${path}: failed validation`]
      : [...own, ...nested];
  });
}

/**
 * Validates the environment at boot so the process dies immediately and
 * loudly rather than on the first request that touches a bad value.
 *
 * @throws Error listing every offending variable by name and its constraints.
 */
export function validateEnv(config: Record<string, unknown>): EnvironmentVariables {
  const validated = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
    // Must stay false: `excludeExtraneousValues` would require @Expose on every
    // field, and unset exposed fields are written back as `undefined`, which
    // would wipe out the class-level defaults above.
    excludeExtraneousValues: false,
  });

  const errors = validateSync(validated, {
    skipMissingProperties: false,
    forbidUnknownValues: true,
  });

  if (errors.length > 0) {
    const details = describeErrors(errors);
    throw new Error(
      [
        `Environment validation failed — ${details.length} variable(s) missing or invalid:`,
        ...details,
        '',
        'Set them in .env.local / .env (or the process environment) and restart.',
        'Values are deliberately omitted here because they may contain credentials.',
      ].join('\n'),
    );
  }

  assertDistinctJwtSecrets(validated);
  assertRateLimitingInProduction(validated);

  return validated;
}
