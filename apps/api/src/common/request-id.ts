import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';

import type { Request, Response } from 'express';

/**
 * One id per request, carried from the phone into the server's logs.
 *
 * WHY IT EXISTS: a support conversation currently goes "it failed at about
 * eleven" and ends with somebody grepping an hour of logs. With this, the app's
 * own console line and the API's line for the same request share a token, and
 * the search is exact.
 *
 * WHAT IT IS NOT: distributed tracing. There is no span, no propagation
 * context, no collector and no sampling — a string on a log line is enough for
 * an application this size, and anything more would be infrastructure nobody
 * asked for.
 */

export const REQUEST_ID_HEADER = 'x-request-id';

/** Where the resolved id is stashed for the interceptor and the filter. */
export const REQUEST_ID_PROPERTY = 'stockerRequestId';

/**
 * What a client is allowed to supply.
 *
 * DELIBERATELY NARROW, and this is the security-relevant part of the file. The
 * value ends up in log lines verbatim, so anything that could forge a log entry
 * has to be impossible by construction: a newline would let a caller inject a
 * fabricated line, and an escape sequence could rewrite a terminal reading it.
 * Alphanumerics, dashes and underscores cannot do either.
 */
const ACCEPTABLE = /^[A-Za-z0-9_-]{8,64}$/;

/** 16 hex characters. Short enough to read over a phone, wide enough not to collide. */
export function generateRequestId(): string {
  return randomBytes(8).toString('hex');
}

/**
 * Resolves the id for a request: the caller's if it is acceptable, a fresh one
 * otherwise. Never throws, and never returns an empty string.
 */
export function resolveRequestId(value: unknown): string {
  if (typeof value === 'string' && ACCEPTABLE.test(value)) {
    return value;
  }
  return generateRequestId();
}

/** Reads the id a middleware already resolved, or `undefined` before it ran. */
export function readRequestId(request: Request): string | undefined {
  const value = (request as Request & Record<string, unknown>)[REQUEST_ID_PROPERTY];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Assigns the id and echoes it back, so a client can quote it without having to
 * have sent one.
 */
export function attachRequestId(request: Request, response: Response): string {
  const existing = readRequestId(request);
  if (existing !== undefined) return existing;

  const header = request.headers[REQUEST_ID_HEADER];
  const id = resolveRequestId(Array.isArray(header) ? header[0] : header);

  (request as Request & Record<string, unknown>)[REQUEST_ID_PROPERTY] = id;
  response.setHeader('X-Request-Id', id);
  return id;
}

/* -------------------------------------------------------------------------- */
/* Ambient access (Phase 14)                                                  */
/* -------------------------------------------------------------------------- */

/**
 * The same id, readable from code that never sees the Request object.
 *
 * ==================== WHY THIS IS NOT A SECOND SYSTEM ====================
 * There is one request id, generated once by `attachRequestId` above, echoed in
 * the `X-Request-Id` header and written on every log line. This adds no new id
 * and no new generator — it stores THAT id in an AsyncLocalStorage so a service
 * five calls deep can stamp it onto an audit record without every signature
 * between here and there growing a `requestId` parameter.
 *
 * Ambient state is a real cost and it is worth being clear about why it is paid
 * only here. The alternative was threading one string through roughly thirty
 * service methods across eight modules for a field that is pure correlation and
 * changes no behaviour. The ACTOR is not carried this way and must not be — an
 * audit record's actor decides what the record means, so it stays an explicit
 * parameter that a reader can see at the call site.
 *
 * Reads return `undefined` outside a request — a script, a test, a startup task
 * — and callers treat that as "no correlation available" rather than an error.
 * ========================================================================
 */

interface RequestContextStore {
  readonly requestId: string;
}

const storage = new AsyncLocalStorage<RequestContextStore>();

/** Runs `work` with `requestId` readable by everything it awaits. */
export function runWithRequestId<T>(requestId: string, work: () => T): T {
  return storage.run({ requestId }, work);
}

/** The current request's id, or `undefined` outside a request. */
export function currentRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}
