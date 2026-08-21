/**
 * One error type the whole app understands.
 *
 * `normalizeError` is the single funnel: the Axios response interceptor runs
 * every failure through it, so no screen, hook or query ever handles a raw
 * `AxiosError`.
 */

import axios from 'axios';

import { isApiFailure, type ApiErrorCode, type ApiErrorDetail } from '@/types/api';

export interface ApiErrorOptions {
  code: ApiErrorCode;
  status?: number | undefined;
  details?: ApiErrorDetail[] | undefined;
  cause?: unknown;
}

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  /** HTTP status, or undefined when the request never reached the server. */
  readonly status: number | undefined;
  readonly details: ApiErrorDetail[] | undefined;

  constructor(message: string, options: ApiErrorOptions) {
    super(message);
    this.name = 'ApiError';
    this.code = options.code;
    this.status = options.status;
    this.details = options.details;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
    // Restores the prototype chain, which TS down-levelling of `extends Error`
    // breaks; without it `err instanceof ApiError` is false.
    Object.setPrototypeOf(this, ApiError.prototype);
  }

  get isNetworkError(): boolean {
    return this.code === 'NETWORK_ERROR';
  }

  get isTimeout(): boolean {
    return this.code === 'TIMEOUT';
  }

  get isUnauthorized(): boolean {
    return this.code === 'UNAUTHORIZED' || this.status === 401;
  }
}

/** HTTP status -> code, for servers that answer without our envelope. */
function codeFromStatus(status: number): ApiErrorCode {
  switch (status) {
    case 400:
    case 422:
      return 'VALIDATION_ERROR';
    case 401:
      return 'UNAUTHORIZED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 429:
      return 'RATE_LIMITED';
    case 503:
    case 504:
      return 'SERVICE_UNAVAILABLE';
    default:
      return status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'UNKNOWN';
  }
}

function isTimeoutCode(code: string | undefined): boolean {
  return code === 'ECONNABORTED' || code === 'ETIMEDOUT';
}

export function normalizeError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;

  if (axios.isAxiosError(error)) {
    const response = error.response;

    if (response) {
      const body: unknown = response.data;

      // Preferred path: the server spoke our envelope.
      if (isApiFailure(body)) {
        return new ApiError(body.error.message, {
          code: body.error.code,
          status: response.status,
          details: body.error.details,
          cause: error,
        });
      }

      // Proxy, gateway or an unexpected handler — fall back to the status.
      return new ApiError(error.message, {
        code: codeFromStatus(response.status),
        status: response.status,
        cause: error,
      });
    }

    if (isTimeoutCode(error.code)) {
      return new ApiError('The request timed out.', { code: 'TIMEOUT', cause: error });
    }

    // A deliberate abort (React Query cancelling a superseded query, a screen
    // unmounting) is not a failure. Reporting it as NETWORK_ERROR would show
    // "No connection" for something the app itself caused.
    if (axios.isCancel(error) || error.code === 'ERR_CANCELED') {
      return new ApiError('The request was cancelled.', { code: 'UNKNOWN', cause: error });
    }

    // No response at all: DNS failure, offline, connection refused.
    return new ApiError('Unable to reach the server.', { code: 'NETWORK_ERROR', cause: error });
  }

  if (error instanceof Error) {
    return new ApiError(error.message, { code: 'UNKNOWN', cause: error });
  }

  return new ApiError('An unexpected error occurred.', { code: 'UNKNOWN', cause: error });
}

/**
 * Short, human sentences safe to render directly in `ErrorState`. Never leaks a
 * status code, stack trace or server-side wording.
 */
const USER_MESSAGES: Record<ApiErrorCode, string> = {
  VALIDATION_ERROR: 'Some of the information entered is not valid. Please check and try again.',
  BAD_REQUEST: "That request couldn't be processed. Please check your input and try again.",
  UNAUTHORIZED: 'Your session has expired. Please sign in again.',
  FORBIDDEN: "You don't have permission to do that.",
  NOT_FOUND: "We couldn't find what you were looking for.",
  CONFLICT: 'That change conflicts with existing data. Refresh and try again.',
  UNPROCESSABLE_ENTITY: "That change couldn't be applied. Please review the details and try again.",
  RATE_LIMITED: 'Too many requests. Please wait a moment and try again.',
  INTERNAL_SERVER_ERROR: 'Something went wrong on our end. Please try again shortly.',
  SERVICE_UNAVAILABLE: 'The service is temporarily unavailable. Please try again shortly.',
  NETWORK_ERROR: 'No connection. Check your internet and try again.',
  TIMEOUT: 'That took too long to respond. Please try again.',
  UNKNOWN: 'Something went wrong. Please try again.',
};

export function getUserMessage(error: ApiError): string {
  return USER_MESSAGES[error.code];
}
