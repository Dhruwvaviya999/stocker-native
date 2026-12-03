/**
 * The app's one logging seam.
 *
 * Two jobs, and only two:
 *
 *   1. keep development output useful without letting it ship — a release build
 *      prints warnings and errors and nothing else, so a shelf-side crash report
 *      is not buried under a thousand debug lines;
 *   2. make it HARD to log a secret. Every structured payload goes through
 *      `redact` before it reaches the console, so a token that finds its way into
 *      a context object is printed as `[redacted]` rather than as itself.
 *
 * Rule of thumb for callers: log the SHAPE of a failure (scope, code, status),
 * never its contents. Request bodies, responses, personal details and business
 * data do not belong here even in development — an `ApiError` from `/auth/refresh`
 * carries the refresh token on its `cause`, which is exactly why nothing in this
 * app logs an error object whole.
 */

import { env } from '@/lib/env';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** Ordered least → most severe. */
const SEVERITY: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];

/**
 * Development prints everything; a release build starts at `warn`.
 *
 * Not configurable at runtime on purpose. A switch that can turn verbose
 * logging on in production is a switch that will eventually be left on.
 */
const MIN_LEVEL: LogLevel = env.isDev ? 'debug' : 'warn';

function isEnabled(level: LogLevel): boolean {
  return SEVERITY.indexOf(level) >= SEVERITY.indexOf(MIN_LEVEL);
}

/**
 * Property names whose VALUE is never printed, matched case-insensitively as a
 * substring so `accessToken`, `refresh_token` and `Authorization` are all caught
 * by the three entries that name them.
 */
const SECRET_KEY_PATTERNS: readonly string[] = [
  'token',
  'password',
  'secret',
  'authorization',
  'credential',
  'passphrase',
  'apikey',
  'api_key',
  'cookie',
  'session',
  'mongodb',
  'uri',
  'idempotencykey',
  'fingerprint',
];

const REDACTED = '[redacted]';

/** How deep `redact` will walk before giving up. Guards against cycles too. */
const MAX_DEPTH = 4;

function isSecretKey(key: string): boolean {
  const lowered = key.toLowerCase();
  return SECRET_KEY_PATTERNS.some((pattern) => lowered.includes(pattern));
}

/**
 * Returns a copy of `value` with every secret-looking property replaced.
 *
 * Deliberately conservative: an unrecognised object type (a Map, a class
 * instance, an Error) is summarised rather than walked, because walking it is
 * how a token nested three levels inside a `cause` chain ends up on screen.
 */
export function redact(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;

  const kind = typeof value;
  if (kind === 'string' || kind === 'number' || kind === 'boolean') return value;
  if (kind === 'bigint' || kind === 'symbol' || kind === 'function') return `[${kind}]`;

  if (depth >= MAX_DEPTH) return '[depth limit]';

  if (Array.isArray(value)) {
    return value.map((entry) => redact(entry, depth + 1));
  }

  // An Error prints as its name and message. NOT its `cause`, which for an
  // ApiError is the originating axios request — headers, body and all.
  if (value instanceof Error) {
    return `${value.name}: ${value.message}`;
  }

  // Anything with a bespoke prototype (Map, Set, Date, a class instance) is not
  // safe to enumerate blindly.
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return `[${(value as object).constructor?.name ?? 'object'}]`;
  }

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    out[key] = isSecretKey(key) ? REDACTED : redact(entry, depth + 1);
  }
  return out;
}

export type LogContext = Readonly<Record<string, unknown>>;

const CONSOLE: Record<LogLevel, (...args: unknown[]) => void> = {
  debug: (...args) => {
    console.log(...args);
  },
  info: (...args) => {
    console.info(...args);
  },
  warn: (...args) => {
    console.warn(...args);
  },
  error: (...args) => {
    console.error(...args);
  },
};

function emit(level: LogLevel, scope: string, message: string, context?: LogContext): void {
  if (!isEnabled(level)) return;

  const prefix = `[${scope}] ${message}`;
  if (context === undefined) {
    CONSOLE[level](prefix);
    return;
  }

  CONSOLE[level](prefix, redact(context));
}

export interface Logger {
  debug: (message: string, context?: LogContext) => void;
  info: (message: string, context?: LogContext) => void;
  warn: (message: string, context?: LogContext) => void;
  error: (message: string, context?: LogContext) => void;
}

/**
 * A logger bound to one subsystem, e.g. `createLogger('api')`.
 *
 * The scope is what makes a log line greppable, and what lets a reader tell a
 * network failure in the query layer from one in the scanner.
 */
export function createLogger(scope: string): Logger {
  return {
    debug: (message, context) => {
      emit('debug', scope, message, context);
    },
    info: (message, context) => {
      emit('info', scope, message, context);
    },
    warn: (message, context) => {
      emit('warn', scope, message, context);
    },
    error: (message, context) => {
      emit('error', scope, message, context);
    },
  };
}

/** The minimum level this build will print. Exported for the logging tests. */
export const minLogLevel: LogLevel = MIN_LEVEL;
