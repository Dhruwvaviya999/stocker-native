/**
 * Startup measurement, in about forty lines.
 *
 * Not a profiler and not a metrics pipeline — this exists so that "is startup
 * slow?" is answered with numbers from the actual device rather than with an
 * opinion. It records four marks and prints the intervals between them once,
 * in development only.
 *
 *   moduleLoad      this file was evaluated. The closest thing JS has to
 *                   "the bundle finished parsing"; everything before it is
 *                   native init and bundle load, which JS cannot see.
 *   bootstrapStart  the root layout mounted and the session restore began.
 *   sessionReady    authentication and company context are settled — the
 *                   minimum boot decision, and the moment the splash may go.
 *   firstScreen     the navigator rendered.
 *
 * The gap that matters is `bootstrapStart -> sessionReady`, because that is the
 * only part this app controls: it is one keychain read, one storage read and,
 * when there is a network, one `/auth/me`.
 */

import { env } from '@/lib/env';

import { createLogger } from './logger';

const log = createLogger('boot');

export type BootMark = 'moduleLoad' | 'bootstrapStart' | 'sessionReady' | 'firstScreen';

const marks = new Map<BootMark, number>();

/** Records a mark the first time it is seen. Later calls are ignored. */
export function markBoot(mark: BootMark): void {
  if (marks.has(mark)) return;
  marks.set(mark, Date.now());

  if (mark === 'firstScreen') reportBoot();
}

function since(from: BootMark, to: BootMark): number | null {
  const start = marks.get(from);
  const end = marks.get(to);
  if (start === undefined || end === undefined) return null;
  return end - start;
}

function reportBoot(): void {
  if (!env.isDev) return;

  log.info('startup', {
    // Milliseconds. Named for the interval rather than the mark, so the numbers
    // read as durations without anyone having to subtract them.
    jsInitToBootstrapMs: since('moduleLoad', 'bootstrapStart'),
    sessionRestoreMs: since('bootstrapStart', 'sessionReady'),
    sessionToFirstScreenMs: since('sessionReady', 'firstScreen'),
    totalMs: since('moduleLoad', 'firstScreen'),
  });
}

/** The recorded marks, for the startup test. */
export function bootMarks(): ReadonlyMap<BootMark, number> {
  return marks;
}

/** Test seam. */
export function resetBootMarks(): void {
  marks.clear();
}

// Evaluated at import, which is the point: it is the earliest moment JS can
// observe. The root layout imports this module, so it runs before any component.
markBoot('moduleLoad');
