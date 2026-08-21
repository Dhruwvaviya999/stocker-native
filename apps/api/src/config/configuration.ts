import { ENV_DEFAULTS, Environment, LogLevel, MAX_PORT, MIN_PORT } from './env.validation';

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
  };
};
