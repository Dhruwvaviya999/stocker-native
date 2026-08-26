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
  /**
   * The id this request was logged under.
   *
   * On failures ONLY. A user who reports "it said something went wrong" can
   * quote this and the exact server-side line is one search away — which is the
   * entire reason the id exists. Success needs no such handle.
   */
  requestId?: string;
}

export type ApiResponse<T> = ApiSuccessResponse<T> | ApiErrorResponse;
