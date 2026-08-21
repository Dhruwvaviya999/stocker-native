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
} as const;

export const MIN_PORT = 1;
export const MAX_PORT = 65535;

/**
 * A wrong connection string is the most common misconfiguration, and Mongoose
 * only surfaces it on the first query. Reject it at boot instead.
 */
const MONGODB_URI_PATTERN = /^mongodb(\+srv)?:\/\/.+/;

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

  return validated;
}
