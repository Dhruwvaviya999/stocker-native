import type { ErrorCode } from '../enums/error-code.enum';

/**
 * Wire contract shared with the mobile client. Type-only on purpose:
 * these declarations can be mirrored verbatim by any consumer.
 */

export interface ApiSuccessResponse<T> {
  success: true;
  data: T;
  /** ISO-8601 timestamp of when the response was produced. */
  timestamp: string;
  /** Request path the response belongs to. */
  path: string;
}

export interface ApiErrorDetail {
  /** Dotted path of the offending field, e.g. `address.city`. */
  field: string;
  /** Human-readable constraint messages for that field. */
  constraints: string[];
}

export interface ApiError {
  code: ErrorCode;
  message: string;
  /** Populated for validation failures only. */
  details?: ApiErrorDetail[];
}

export interface ApiErrorResponse {
  success: false;
  error: ApiError;
  timestamp: string;
  path: string;
}

export type ApiResponse<T> = ApiSuccessResponse<T> | ApiErrorResponse;
