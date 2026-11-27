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
  /**
   * Whether the app already believed it was offline when this request was
   * dispatched.
   *
   * The single fact that turns "we do not know what happened" into "nothing
   * happened": a request that never left a device with no connection cannot
   * have moved stock. See `mutationCertainty`.
   */
  dispatchedOffline?: boolean | undefined;
}

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  /** HTTP status, or undefined when the request never reached the server. */
  readonly status: number | undefined;
  readonly details: ApiErrorDetail[] | undefined;
  /** See {@link ApiErrorOptions.dispatchedOffline}. */
  readonly dispatchedOffline: boolean;

  constructor(message: string, options: ApiErrorOptions) {
    super(message);
    this.name = 'ApiError';
    this.code = options.code;
    this.status = options.status;
    this.details = options.details;
    this.dispatchedOffline = options.dispatchedOffline ?? false;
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

  /**
   * True when the app itself cancelled the request — a superseded search, a
   * screen that unmounted, a scanner sheet that closed.
   *
   * NOT a failure, and never something to show: the caller asked for this.
   */
  get isCancelled(): boolean {
    return this.code === 'CANCELLED';
  }

  /** Nothing came back at all: no status, no body. */
  get isTransportFailure(): boolean {
    return this.status === undefined && (this.isNetworkError || this.isTimeout);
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
    // "No connection" for something the app itself caused, and reporting it as
    // UNKNOWN would make it indistinguishable from a real fault in the retry
    // and network-monitor rules that now branch on it.
    if (axios.isCancel(error) || error.code === 'ERR_CANCELED') {
      return new ApiError('The request was cancelled.', { code: 'CANCELLED', cause: error });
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
  AUTH_INVALID_CREDENTIALS: 'Incorrect username or password.',
  AUTH_UNAUTHORIZED: 'Your session has expired. Please sign in again.',
  AUTH_TOKEN_EXPIRED: 'Your session has expired. Please sign in again.',
  AUTH_REFRESH_INVALID: 'Your session has expired. Please sign in again.',
  AUTH_ACCOUNT_DISABLED: 'Your account has been deactivated. Ask your administrator.',
  AUTH_EMAIL_EXISTS: 'An account with that email already exists.',
  AUTH_COMPANY_NOT_FOUND: "We couldn't find a company with that code.",
  AUTH_COMPANY_INACTIVE: "This company's account is suspended. Contact support.",

  // All three "cannot see this company" cases share one message, because the
  // server deliberately does not distinguish them — telling them apart would
  // turn a company id into a way of probing which tenants exist.
  COMPANY_NOT_FOUND: "We couldn't find that company.",
  COMPANY_INACTIVE: 'That company is no longer active.',
  COMPANY_ACCESS_DENIED: "You don't have access to that company.",
  COMPANY_CODE_EXISTS: 'That company code is already taken.',
  MEMBERSHIP_NOT_FOUND: "We couldn't find that member.",
  MEMBERSHIP_INACTIVE: "That member's access has been removed.",
  MEMBERSHIP_ALREADY_EXISTS: 'That person is already a member of this company.',
  PERMISSION_DENIED: "You don't have permission to do that.",

  CATEGORY_NOT_FOUND: "We couldn't find that category.",
  CATEGORY_ALREADY_EXISTS: 'A category with that name already exists.',
  CATEGORY_INACTIVE: 'That category is inactive and cannot be used.',
  BRAND_NOT_FOUND: "We couldn't find that brand.",
  BRAND_ALREADY_EXISTS: 'A brand with that name already exists.',
  BRAND_INACTIVE: 'That brand is inactive and cannot be used.',
  PRODUCT_NOT_FOUND: "We couldn't find that product.",
  PRODUCT_ALREADY_EXISTS: 'A product with that article number already exists.',
  VARIANT_NOT_FOUND: "We couldn't find that variant.",
  VARIANT_SKU_EXISTS: 'That SKU is already used by another variant.',
  VARIANT_BARCODE_EXISTS: 'That barcode is already used by another variant.',
  VARIANT_ALREADY_EXISTS: 'This product already has a variant with that size, colour and size type.',
  IMAGE_UPLOAD_NOT_CONFIGURED: "Photo upload isn't set up yet. Ask your administrator.",

  SUPPLIER_NOT_FOUND: "We couldn't find that supplier.",
  SUPPLIER_INACTIVE: 'That supplier is inactive. Reactivate it before placing a new order.',
  SUPPLIER_ALREADY_EXISTS: 'A supplier with that name already exists.',
  PURCHASE_ORDER_NOT_FOUND: "We couldn't find that purchase order.",
  // Deliberately generic — the server's own message names the CURRENT state,
  // which is what tells somebody whether they are too early or too late.
  PURCHASE_ORDER_INVALID_STATUS: "That purchase order can't be changed in its current state.",
  PURCHASE_ORDER_EMPTY: 'Add at least one item to this purchase order.',
  PURCHASE_ORDER_NUMBER_EXISTS: 'That purchase order number is already in use. Please try again.',
  PURCHASE_ITEM_NOT_FOUND: 'One of the lines is not part of this purchase order.',
  PURCHASE_ITEM_DUPLICATE: 'Each item may appear only once. Combine the quantities instead.',
  RECEIVING_INVALID_QUANTITY: 'Enter a whole number of units greater than zero.',
  // The specific figure lives in `details`; `getPurchasingErrorMessage` renders
  // the useful version ("Only 10 units remain to be received").
  RECEIVING_EXCEEDS_ORDERED: 'That is more than remains to be received on this line.',
  RECEIVING_NOT_ALLOWED: "Goods can't be received against this purchase order.",
  PURCHASE_RETURN_NOT_ALLOWED:
    'Goods can only be returned on a purchase order that has received stock.',
  PURCHASE_RETURN_EXCEEDS_RECEIVED: "You can't return more than was received on this line.",
  RECEIVING_EMPTY: 'Enter a quantity for at least one item.',

  CUSTOMER_NOT_FOUND: "We couldn't find that customer.",
  CUSTOMER_INACTIVE: 'That customer is inactive. Reactivate them before making a new sale.',
  SALE_NOT_FOUND: "We couldn't find that sale.",
  // Deliberately generic — the server's own message names the CURRENT state,
  // which is what tells somebody whether they are too early or too late.
  SALE_INVALID_STATUS: "That sale can't be changed in its current state.",
  SALE_EMPTY: 'Add at least one item to this sale.',
  SALE_ITEM_DUPLICATE: 'Each item may appear only once. Combine the quantities instead.',
  SALE_NUMBER_EXISTS: 'That sale number is already in use. Please try again.',

  INVENTORY_NOT_FOUND: "We couldn't find that stock position.",
  // Deliberately generic. The specific figure lives in `details`, and
  // `getStockErrorMessage` in the inventory feature renders the useful version
  // ("Only 4 available at Shop") — this is the fallback when it is unavailable.
  INSUFFICIENT_STOCK: 'There is not enough stock at that location.',
  VARIANT_INACTIVE: 'That variant is inactive, so stock cannot be moved for it.',
  SAME_LOCATION_TRANSFER: 'Choose two different locations to transfer between.',
  IDEMPOTENCY_KEY_REUSED:
    'This looks like a different operation reusing an earlier reference. Start it again.',
  INVENTORY_CONFLICT: 'The stock level changed while you were working. Refresh and try again.',
  // Says what it means WITHOUT naming the database: an operator sees a refusal
  // they can report, not an implementation detail they can act on incorrectly.
  TRANSACTION_UNAVAILABLE:
    'Stock changes are temporarily unavailable on the server. Nothing was changed. Contact your administrator.',

  // Deliberately generic — the server's own message names which end of the
  // range is wrong, which is what somebody needs to fix it. See
  // `getReportErrorMessage`, which prefers it.
  REPORT_INVALID_RANGE: 'That date range cannot be reported on. Choose a different period.',
  REPORT_INVALID_GROUPING: 'That report cannot be grouped or sorted that way.',

  NETWORK_ERROR: 'No connection. Check your internet and try again.',
  TIMEOUT: 'That took too long to respond. Please try again.',
  // Rendered essentially never: the UI treats a cancellation as "nothing
  // happened" rather than as an error. The entry exists so the mapping stays
  // exhaustive over ApiErrorCode.
  CANCELLED: 'That request was cancelled.',
  UNKNOWN: 'Something went wrong. Please try again.',
};

export function getUserMessage(error: ApiError): string {
  return USER_MESSAGES[error.code];
}
