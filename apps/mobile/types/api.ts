/**
 * The API envelope, mirrored exactly from the backend.
 *
 * Every response the server produces is wrapped; the Axios response
 * interceptor unwraps `data` so feature code never sees the envelope. The
 * types and guards here exist for the interceptor, for error normalisation,
 * and for the rare place where a response is worth parsing strictly.
 */

import { z } from 'zod';

/**
 * Server-emitted codes plus three client-side ones the network layer
 * synthesises when no response ever arrived.
 */
export const API_ERROR_CODES = [
  // Must stay in step with the API's `ErrorCode` enum
  // (apps/api/src/common/enums/error-code.enum.ts) — a code the server can emit
  // but this list omits fails the envelope schema and degrades to UNKNOWN.
  'VALIDATION_ERROR',
  'BAD_REQUEST',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'UNPROCESSABLE_ENTITY',
  'RATE_LIMITED',
  'INTERNAL_SERVER_ERROR',
  'SERVICE_UNAVAILABLE',
  // Client-side only — produced by `normalizeError`, never by the server.
  'NETWORK_ERROR',
  'TIMEOUT',
  'UNKNOWN',
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

/** Field-level validation failure, one entry per offending field. */
export interface ApiErrorDetail {
  field: string;
  constraints: string[];
}

export interface ApiSuccess<T> {
  success: true;
  data: T;
  timestamp: string;
  path: string;
}

export interface ApiFailure {
  success: false;
  error: {
    code: ApiErrorCode;
    message: string;
    details?: ApiErrorDetail[];
  };
  timestamp: string;
  path: string;
}

export type ApiEnvelope<T> = ApiSuccess<T> | ApiFailure;

/* -------------------------------------------------------------------------- */
/* Schemas                                                                    */
/* -------------------------------------------------------------------------- */

export const apiErrorCodeSchema = z.enum(API_ERROR_CODES);

export const apiErrorDetailSchema = z.object({
  field: z.string(),
  constraints: z.array(z.string()),
});

export const apiFailureSchema = z.object({
  success: z.literal(false),
  error: z.object({
    code: apiErrorCodeSchema,
    message: z.string(),
    details: z.array(apiErrorDetailSchema).optional(),
  }),
  timestamp: z.string(),
  path: z.string(),
});

/** `apiSuccessSchema(userSchema)` -> schema for `ApiSuccess<User>`. */
export function apiSuccessSchema<TSchema extends z.ZodType>(data: TSchema) {
  return z.object({
    success: z.literal(true),
    data,
    timestamp: z.string(),
    path: z.string(),
  });
}

/** Full envelope schema for the places where strict parsing is worth the cost. */
export function apiEnvelopeSchema<TSchema extends z.ZodType>(data: TSchema) {
  return z.union([apiSuccessSchema(data), apiFailureSchema]);
}

/* -------------------------------------------------------------------------- */
/* Guards                                                                     */
/* -------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Cheap structural check used by the response interceptor on every request —
 * deliberately not a Zod parse, since `data` is unknown at that point and
 * validating it would mean walking the whole payload twice.
 */
export function isApiSuccessEnvelope(body: unknown): body is ApiSuccess<unknown> {
  return isRecord(body) && body.success === true && 'data' in body;
}

/** Strict check — error bodies are small, so parsing them properly is free. */
export function isApiFailure(body: unknown): body is ApiFailure {
  return apiFailureSchema.safeParse(body).success;
}
