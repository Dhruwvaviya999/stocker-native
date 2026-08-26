import type { Logger } from '@nestjs/common';

/**
 * The environment check every administrative script runs before it touches
 * anything.
 *
 * ============================== WHY ==============================
 * These scripts seed data, promote accounts to SUPER_ADMIN and rewrite
 * collections. Each of them already refuses to overwrite existing data, which
 * is a good check about *what* it writes and says nothing about *where*.
 *
 * They read the same `.env` the API reads. Run one on a machine whose
 * environment points at production — a deploy host, a shell with the wrong
 * variables exported, a copied connection string — and it will happily seed a
 * live company or grant somebody platform authority, having reported success.
 *
 * This makes that require an explicit, deliberately awkward opt-in, and prints
 * where the script is about to act before it acts.
 * =================================================================
 */

/**
 * The opt-in. Long and unmistakable on purpose: nobody sets this by accident,
 * and it reads as a decision in a shell history.
 */
export const PRODUCTION_OVERRIDE_ENV = 'STOCKER_ALLOW_PRODUCTION_SCRIPT';
export const PRODUCTION_OVERRIDE_VALUE = 'i-understand-this-writes-to-production';

export interface ScriptTarget {
  readonly nodeEnv: string;
  /** Database name only. The URI is never read here — it embeds a password. */
  readonly database: string;
}

/**
 * Reads the database name from the environment without touching the credentials
 * in it.
 *
 * `MONGODB_DB_NAME` wins when set, exactly as it does for the application;
 * otherwise the name is the URI's path segment. A URI that names no database is
 * reported as `<from connection string>` rather than guessed at.
 */
export function readScriptTarget(env: NodeJS.ProcessEnv = process.env): ScriptTarget {
  const nodeEnv = env.NODE_ENV?.trim() ?? 'development';
  const override = env.MONGODB_DB_NAME?.trim();

  if (override !== undefined && override !== '') {
    return { nodeEnv, database: override };
  }

  const uri = env.MONGODB_URI?.trim() ?? '';
  try {
    const path = new URL(uri).pathname.replace(/^\//, '').split('?')[0] ?? '';
    return { nodeEnv, database: path === '' ? '<from connection string>' : path };
  } catch {
    return { nodeEnv, database: '<unknown>' };
  }
}

/**
 * Announces the target and refuses to continue against production.
 *
 * Call it as the FIRST thing in a script's `main`, before the Nest context is
 * created — a refusal should not first open a connection to the database it is
 * refusing to touch.
 *
 * @returns `true` when it is safe to proceed. Never throws; the caller exits.
 */
export function assertSafeScriptEnvironment(
  logger: Logger,
  action: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const target = readScriptTarget(env);

  // Printed every time, not only on refusal. The most useful line in the output
  // of a seed script is the one that says which database it is about to fill.
  logger.log(`${action} — environment: ${target.nodeEnv}, database: ${target.database}`);

  if (target.nodeEnv !== 'production') return true;

  if (env[PRODUCTION_OVERRIDE_ENV] === PRODUCTION_OVERRIDE_VALUE) {
    logger.warn(
      `NODE_ENV is production and ${PRODUCTION_OVERRIDE_ENV} is set. Proceeding — this writes to a production database.`,
    );
    return true;
  }

  logger.error(
    [
      `Refusing to run: NODE_ENV is "production".`,
      '',
      'This script writes to the database named above. If that really is what',
      'you want, re-run with:',
      '',
      `  ${PRODUCTION_OVERRIDE_ENV}=${PRODUCTION_OVERRIDE_VALUE}`,
      '',
      'If it is not, check MONGODB_URI / NODE_ENV in your environment.',
    ].join('\n'),
  );

  return false;
}

/**
 * Announces the target WITHOUT refusing.
 *
 * For the scripts that are legitimate production operations: creating indexes
 * and running a migration are things you do to a live database on purpose, and
 * a guard that blocked them would only teach whoever is deploying to set the
 * override permanently — which is how a safety check stops being one.
 *
 * They still print where they are pointed, because the most common mistake with
 * an operational script is running it against the wrong environment, and one
 * line of output is what makes that visible.
 */
export function announceScriptTarget(logger: Logger, action: string): ScriptTarget {
  const target = readScriptTarget();
  logger.log(`${action} — environment: ${target.nodeEnv}, database: ${target.database}`);
  return target;
}
