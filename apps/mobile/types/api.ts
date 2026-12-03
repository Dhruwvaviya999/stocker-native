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
  // (apps/api/src/common/enums/error-code.enum.ts). A code the server can emit
  // but this list omits fails the envelope schema, and the error then degrades
  // to whatever its HTTP status implies — so an omission is not a crash, it is
  // a specific message quietly replaced by a vague one.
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

  // Authentication. More specific than the status on purpose: AUTH_TOKEN_EXPIRED
  // means "refresh and retry" while AUTH_UNAUTHORIZED means "sign in again",
  // even though both arrive as 401.
  'AUTH_INVALID_CREDENTIALS',
  'AUTH_UNAUTHORIZED',
  'AUTH_TOKEN_EXPIRED',
  'AUTH_REFRESH_INVALID',
  'AUTH_ACCOUNT_DISABLED',
  'AUTH_EMAIL_EXISTS',
  'AUTH_COMPANY_NOT_FOUND',
  'AUTH_COMPANY_INACTIVE',

  // Tenancy and authorisation.
  'COMPANY_NOT_FOUND',
  'COMPANY_INACTIVE',
  'COMPANY_ACCESS_DENIED',
  'COMPANY_CODE_EXISTS',
  'MEMBERSHIP_NOT_FOUND',
  'MEMBERSHIP_INACTIVE',
  'MEMBERSHIP_ALREADY_EXISTS',
  'PERMISSION_DENIED',

  // Catalog.
  'CATEGORY_NOT_FOUND',
  'CATEGORY_ALREADY_EXISTS',
  'CATEGORY_INACTIVE',
  'BRAND_NOT_FOUND',
  'BRAND_ALREADY_EXISTS',
  'BRAND_INACTIVE',
  'PRODUCT_NOT_FOUND',
  'PRODUCT_ALREADY_EXISTS',
  'VARIANT_NOT_FOUND',
  'VARIANT_SKU_EXISTS',
  'VARIANT_BARCODE_EXISTS',
  'VARIANT_ALREADY_EXISTS',
  'IMAGE_UPLOAD_NOT_CONFIGURED',

  // Suppliers and purchasing (Phase 6).
  'SUPPLIER_NOT_FOUND',
  'SUPPLIER_INACTIVE',
  'SUPPLIER_ALREADY_EXISTS',
  'PURCHASE_ORDER_NOT_FOUND',
  'PURCHASE_ORDER_INVALID_STATUS',
  'PURCHASE_ORDER_EMPTY',
  'PURCHASE_ORDER_NUMBER_EXISTS',
  'PURCHASE_ITEM_NOT_FOUND',
  'PURCHASE_ITEM_DUPLICATE',
  'RECEIVING_INVALID_QUANTITY',
  'RECEIVING_EXCEEDS_ORDERED',
  'RECEIVING_NOT_ALLOWED',
  'PURCHASE_RETURN_NOT_ALLOWED',
  'PURCHASE_RETURN_EXCEEDS_RECEIVED',
  'RECEIVING_EMPTY',

  // Reporting (Phase 8).
  'REPORT_INVALID_RANGE',
  'REPORT_INVALID_GROUPING',

  // Customers and sales (Phase 7).
  'CUSTOMER_NOT_FOUND',
  'CUSTOMER_INACTIVE',
  'SALE_NOT_FOUND',
  'SALE_INVALID_STATUS',
  'SALE_EMPTY',
  'SALE_ITEM_DUPLICATE',
  'SALE_NUMBER_EXISTS',

  // Inventory.
  'INVENTORY_NOT_FOUND',
  'INSUFFICIENT_STOCK',
  'VARIANT_INACTIVE',
  'SAME_LOCATION_TRANSFER',
  'IDEMPOTENCY_KEY_REUSED',
  'INVENTORY_CONFLICT',
  'TRANSACTION_UNAVAILABLE',

  // Client-side only — produced by `normalizeError`, never by the server.
  'NETWORK_ERROR',
  'TIMEOUT',
  // The app aborted its own request: a superseded search, an unmounted screen,
  // a closed scanner sheet. Distinct from every other code because it is the
  // one that must NEVER be shown to anybody.
  'CANCELLED',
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
  /** The id the server logged this failure under. See `apiFailureSchema`. */
  requestId?: string;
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
  /**
   * The id the server logged this failure under, echoed so a user can quote it.
   *
   * Optional because an older server does not send one, and a client that
   * refused a perfectly good error envelope over a missing diagnostic field
   * would turn a useful message into "something went wrong".
   */
  requestId: z.string().optional(),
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
