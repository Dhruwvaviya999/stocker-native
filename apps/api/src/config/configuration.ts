import {
  CLOUDINARY_URL_PATTERN,
  ENV_DEFAULTS,
  Environment,
  LogLevel,
  MAX_BCRYPT_ROUNDS,
  MAX_PORT,
  MIN_BCRYPT_ROUNDS,
  MIN_PORT,
} from './env.validation';

/** Sentinel meaning "reflect any origin". Parsed here so no other file re-checks it. */
export const ALLOW_ALL_ORIGINS = '*';

/**
 * Used when the version cannot be discovered. `npm_package_version` is exported
 * by pnpm/npm for any process started through a package script, which is how the
 * API runs in both development (`start:dev`) and production (`start:prod`);
 * reading package.json from disk would break once the app runs out of `dist`.
 */
const FALLBACK_API_VERSION = '0.0.0';

export interface DatabaseConfig {
  readonly uri: string;
  /** Optional override; when absent the database encoded in the URI is used. */
  readonly name?: string;
}

export interface AuthConfig {
  /** HS256 signing key for short-lived access tokens. */
  readonly accessSecret: string;
  /** A separate key, so a refresh token can never verify as an access token. */
  readonly refreshSecret: string;
  /** jsonwebtoken duration string, e.g. `15m`. */
  readonly accessTtl: string;
  /** jsonwebtoken duration string, e.g. `30d`. */
  readonly refreshTtl: string;
  readonly bcryptRounds: number;
}

export interface RateLimitConfig {
  /** See `RATE_LIMIT_ENABLED` — off only outside production, for the test suites. */
  readonly enabled: boolean;
}

export interface CloudinaryConfig {
  readonly cloudName: string;
  readonly apiKey: string;
  /** Signs upload requests. Never sent to a client. */
  readonly apiSecret: string;
}

export interface MediaConfig {
  /** `null` when `CLOUDINARY_URL` is unset: uploads are refused, image URLs still accepted. */
  readonly cloudinary: CloudinaryConfig | null;
}

export interface AppConfig {
  readonly nodeEnv: Environment;
  readonly isProduction: boolean;
  readonly isDevelopment: boolean;
  readonly port: number;
  /** Normalised without surrounding slashes, e.g. `api/v1`. */
  readonly apiPrefix: string;
  /** Reported by `GET /health`. */
  readonly apiVersion: string;
  readonly corsOrigins: string[];
  readonly logLevel: LogLevel;
  readonly database: DatabaseConfig;
  readonly auth: AuthConfig;
  readonly rateLimit: RateLimitConfig;
  readonly media: MediaConfig;
}

/** Narrows a raw string to one of `allowed`, without an unchecked cast. */
function toEnum<TValue extends string>(
  allowed: readonly TValue[],
  raw: string | undefined,
  fallback: TValue,
): TValue {
  const candidate = raw?.trim();
  return allowed.find((value) => String(value) === candidate) ?? fallback;
}

function toPort(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw?.trim());
  const isUsable = Number.isInteger(parsed) && parsed >= MIN_PORT && parsed <= MAX_PORT;
  return isUsable ? parsed : fallback;
}

function toBcryptRounds(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw?.trim());
  const isUsable =
    Number.isInteger(parsed) && parsed >= MIN_BCRYPT_ROUNDS && parsed <= MAX_BCRYPT_ROUNDS;
  return isUsable ? parsed : fallback;
}

/** Strips leading/trailing slashes so callers can safely build `/${apiPrefix}`. */
function toApiPrefix(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim().replace(/^\/+|\/+$/g, '') ?? '';
  return trimmed.length > 0 ? trimmed : fallback;
}

function toCorsOrigins(raw: string | undefined): string[] {
  const entries = (raw ?? ENV_DEFAULTS.CORS_ORIGINS)
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  // "*" anywhere in the list wins — mixing it with explicit origins is meaningless.
  if (entries.length === 0 || entries.includes(ALLOW_ALL_ORIGINS)) {
    return [ALLOW_ALL_ORIGINS];
  }
  return entries;
}

function toCloudinary(raw: string | undefined): CloudinaryConfig | null {
  const match = CLOUDINARY_URL_PATTERN.exec(raw?.trim() ?? '');
  if (match === null) return null;
  const [, apiKey, apiSecret, cloudName] = match;
  if (apiKey === undefined || apiSecret === undefined || cloudName === undefined) return null;
  return { cloudName, apiKey, apiSecret };
}

/**
 * Typed configuration factory consumed via `ConfigModule.forRoot({ load: [...] })`.
 * `validateEnv` has already rejected anything malformed by the time this runs,
 * so the fallbacks here are belt-and-braces rather than the primary defence.
 */
export const configuration = (): AppConfig => {
  const env = process.env;
  const nodeEnv = toEnum(Object.values(Environment), env.NODE_ENV, ENV_DEFAULTS.NODE_ENV);

  return {
    nodeEnv,
    isProduction: nodeEnv === Environment.Production,
    isDevelopment: nodeEnv === Environment.Development,
    port: toPort(env.PORT, ENV_DEFAULTS.PORT),
    apiPrefix: toApiPrefix(env.API_PREFIX, ENV_DEFAULTS.API_PREFIX),
    apiVersion: env.npm_package_version?.trim() || FALLBACK_API_VERSION,
    corsOrigins: toCorsOrigins(env.CORS_ORIGINS),
    logLevel: toEnum(Object.values(LogLevel), env.LOG_LEVEL, ENV_DEFAULTS.LOG_LEVEL),
    database: {
      uri: env.MONGODB_URI ?? '',
      name: env.MONGODB_DB_NAME?.trim() || undefined,
    },
    rateLimit: {
      // Defaults to ON. Only an explicit 'false' turns it off, and
      // `validateEnv` refuses that in production.
      enabled: env.RATE_LIMIT_ENABLED?.trim() !== 'false',
    },
    media: {
      cloudinary: toCloudinary(env.CLOUDINARY_URL),
    },
    auth: {
      // validateEnv has already rejected a missing or too-short secret, so the
      // empty fallbacks here are unreachable in a running app.
      accessSecret: env.JWT_ACCESS_SECRET ?? '',
      refreshSecret: env.JWT_REFRESH_SECRET ?? '',
      accessTtl: env.JWT_ACCESS_TTL?.trim() || ENV_DEFAULTS.JWT_ACCESS_TTL,
      refreshTtl: env.JWT_REFRESH_TTL?.trim() || ENV_DEFAULTS.JWT_REFRESH_TTL,
      bcryptRounds: toBcryptRounds(env.BCRYPT_ROUNDS, ENV_DEFAULTS.BCRYPT_ROUNDS),
    },
  };
};
