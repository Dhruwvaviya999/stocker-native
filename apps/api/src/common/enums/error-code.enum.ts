import { HttpStatus } from '@nestjs/common';

/**
 * Stable, transport-agnostic error identifiers returned to clients.
 * Values are part of the public wire contract: never rename, only add.
 */
export enum ErrorCode {
  VALIDATION_ERROR = 'VALIDATION_ERROR',
  BAD_REQUEST = 'BAD_REQUEST',
  UNAUTHORIZED = 'UNAUTHORIZED',
  FORBIDDEN = 'FORBIDDEN',
  NOT_FOUND = 'NOT_FOUND',
  CONFLICT = 'CONFLICT',
  UNPROCESSABLE_ENTITY = 'UNPROCESSABLE_ENTITY',
  RATE_LIMITED = 'RATE_LIMITED',
  INTERNAL_SERVER_ERROR = 'INTERNAL_SERVER_ERROR',
  SERVICE_UNAVAILABLE = 'SERVICE_UNAVAILABLE',

  /**
   * Authentication. These are deliberately more specific than the HTTP status
   * so a client can react differently — `AUTH_TOKEN_EXPIRED` means "refresh and
   * retry", while `AUTH_UNAUTHORIZED` means "sign in again" — even though both
   * are 401. They are only ever set explicitly by the auth layer; the generic
   * status mapping below never produces them.
   */
  AUTH_INVALID_CREDENTIALS = 'AUTH_INVALID_CREDENTIALS',
  AUTH_UNAUTHORIZED = 'AUTH_UNAUTHORIZED',
  AUTH_TOKEN_EXPIRED = 'AUTH_TOKEN_EXPIRED',
  AUTH_REFRESH_INVALID = 'AUTH_REFRESH_INVALID',
  AUTH_ACCOUNT_DISABLED = 'AUTH_ACCOUNT_DISABLED',
  AUTH_EMAIL_EXISTS = 'AUTH_EMAIL_EXISTS',
  /**
   * Company login (company code + username + password). The company checks are
   * reported before credentials on purpose: a company code is printed on the
   * shop's own paperwork and is not a secret, so naming a mistyped code is
   * worth more to a real user than hiding it is worth against an attacker.
   * Unknown username and wrong password still share AUTH_INVALID_CREDENTIALS.
   */
  AUTH_COMPANY_NOT_FOUND = 'AUTH_COMPANY_NOT_FOUND',
  AUTH_COMPANY_INACTIVE = 'AUTH_COMPANY_INACTIVE',

  /**
   * Tenancy and authorisation.
   *
   * Note what is deliberately MISSING: there is no "company not found" for a
   * company the caller cannot see. An unknown id, a company that exists but the
   * caller does not belong to, and a company whose membership was revoked all
   * answer COMPANY_ACCESS_DENIED, because distinguishing them would turn the
   * company id into an oracle for probing which tenants exist.
   *
   * COMPANY_NOT_FOUND is reserved for platform operations, where a SUPER_ADMIN
   * is already entitled to know whether a company exists.
   */
  COMPANY_NOT_FOUND = 'COMPANY_NOT_FOUND',
  COMPANY_INACTIVE = 'COMPANY_INACTIVE',
  COMPANY_ACCESS_DENIED = 'COMPANY_ACCESS_DENIED',
  COMPANY_CODE_EXISTS = 'COMPANY_CODE_EXISTS',
  MEMBERSHIP_NOT_FOUND = 'MEMBERSHIP_NOT_FOUND',
  MEMBERSHIP_INACTIVE = 'MEMBERSHIP_INACTIVE',
  MEMBERSHIP_ALREADY_EXISTS = 'MEMBERSHIP_ALREADY_EXISTS',
  PERMISSION_DENIED = 'PERMISSION_DENIED',

  /**
   * Catalog.
   *
   * NOT_FOUND covers a record in another company too. Every catalog query is
   * scoped to the caller's company, so a foreign id simply does not match —
   * which is both the correct answer and the safe one, since a distinct
   * "exists but not yours" would leak the other tenant's contents.
   *
   * There is deliberately no INVALID_PRODUCT_BRAND / INVALID_PRODUCT_CATEGORY:
   * a product referencing an unknown or foreign brand fails as
   * BRAND_NOT_FOUND, and one referencing a deactivated brand as BRAND_INACTIVE.
   * Those two say strictly more than a generic "invalid" would.
   */
  CATEGORY_NOT_FOUND = 'CATEGORY_NOT_FOUND',
  CATEGORY_ALREADY_EXISTS = 'CATEGORY_ALREADY_EXISTS',
  CATEGORY_INACTIVE = 'CATEGORY_INACTIVE',

  BRAND_NOT_FOUND = 'BRAND_NOT_FOUND',
  BRAND_ALREADY_EXISTS = 'BRAND_ALREADY_EXISTS',
  BRAND_INACTIVE = 'BRAND_INACTIVE',

  PRODUCT_NOT_FOUND = 'PRODUCT_NOT_FOUND',
  /** An article number already used by another product in the same company. */
  PRODUCT_ALREADY_EXISTS = 'PRODUCT_ALREADY_EXISTS',

  VARIANT_NOT_FOUND = 'VARIANT_NOT_FOUND',
  /** Same product + size + colour + size type as an existing variant. */
  VARIANT_ALREADY_EXISTS = 'VARIANT_ALREADY_EXISTS',
  VARIANT_SKU_EXISTS = 'VARIANT_SKU_EXISTS',
  VARIANT_BARCODE_EXISTS = 'VARIANT_BARCODE_EXISTS',
  /**
   * The deployment has no image storage configured (`CLOUDINARY_URL` unset).
   * A 503: nothing the caller sent was wrong, and image URLs still save.
   */
  IMAGE_UPLOAD_NOT_CONFIGURED = 'IMAGE_UPLOAD_NOT_CONFIGURED',

  /**
   * Inventory.
   *
   * INSUFFICIENT_STOCK is the one clients act on most, and it carries the
   * available quantity in `details` so a UI can say "only 4 at Shop" rather
   * than a bare refusal.
   *
   * VARIANT_INACTIVE is separate from VARIANT_NOT_FOUND: a retired variant
   * still exists and its history still resolves, it just cannot take new stock.
   *
   * TRANSACTION_UNAVAILABLE reports a DEPLOYMENT limitation, not a caller
   * mistake — the database cannot guarantee the operation is atomic, so the
   * operation is refused rather than half-applied. It says nothing about the
   * database internals beyond that.
   */
  INVENTORY_NOT_FOUND = 'INVENTORY_NOT_FOUND',
  INSUFFICIENT_STOCK = 'INSUFFICIENT_STOCK',
  VARIANT_INACTIVE = 'VARIANT_INACTIVE',
  SAME_LOCATION_TRANSFER = 'SAME_LOCATION_TRANSFER',
  IDEMPOTENCY_KEY_REUSED = 'IDEMPOTENCY_KEY_REUSED',
  INVENTORY_CONFLICT = 'INVENTORY_CONFLICT',
  TRANSACTION_UNAVAILABLE = 'TRANSACTION_UNAVAILABLE',

  /**
   * Suppliers.
   *
   * SUPPLIER_INACTIVE is separate from SUPPLIER_NOT_FOUND for the same reason
   * the catalog separates them: a deactivated supplier still exists and its
   * historical purchase orders still resolve, it just cannot take new ones.
   * Collapsing the two would tell somebody to go looking for a record that is
   * sitting right there.
   */
  SUPPLIER_NOT_FOUND = 'SUPPLIER_NOT_FOUND',
  SUPPLIER_INACTIVE = 'SUPPLIER_INACTIVE',
  SUPPLIER_ALREADY_EXISTS = 'SUPPLIER_ALREADY_EXISTS',

  /**
   * Purchase orders.
   *
   * PURCHASE_ORDER_INVALID_STATUS carries the state machine's refusals: submit
   * on something already ordered, cancel on something already received, edit on
   * anything past DRAFT. It names the CURRENT state in its message so the caller
   * can tell "you are too late" from "you are too early".
   *
   * There is deliberately no PURCHASE_ORDER_ACCESS_DENIED. A purchase order in
   * another company answers NOT_FOUND, because every query is scoped to the
   * caller's company and a distinct "exists but not yours" would confirm that
   * another tenant holds that id.
   */
  PURCHASE_ORDER_NOT_FOUND = 'PURCHASE_ORDER_NOT_FOUND',
  PURCHASE_ORDER_INVALID_STATUS = 'PURCHASE_ORDER_INVALID_STATUS',
  PURCHASE_ORDER_EMPTY = 'PURCHASE_ORDER_EMPTY',
  PURCHASE_ORDER_NUMBER_EXISTS = 'PURCHASE_ORDER_NUMBER_EXISTS',
  PURCHASE_ITEM_NOT_FOUND = 'PURCHASE_ITEM_NOT_FOUND',
  PURCHASE_ITEM_DUPLICATE = 'PURCHASE_ITEM_DUPLICATE',

  /**
   * Receiving.
   *
   * RECEIVING_EXCEEDS_ORDERED is the one clients act on most, and like
   * INSUFFICIENT_STOCK it carries the remaining quantity in `details` so a UI
   * can say "only 10 units remain to be received" rather than a bare refusal.
   */
  RECEIVING_INVALID_QUANTITY = 'RECEIVING_INVALID_QUANTITY',
  RECEIVING_EXCEEDS_ORDERED = 'RECEIVING_EXCEEDS_ORDERED',
  RECEIVING_NOT_ALLOWED = 'RECEIVING_NOT_ALLOWED',
  RECEIVING_EMPTY = 'RECEIVING_EMPTY',

  /**
   * Returning received goods to a supplier. EXCEEDS_RECEIVED carries the
   * returnable quantity in `details`, like RECEIVING_EXCEEDS_ORDERED.
   */
  PURCHASE_RETURN_NOT_ALLOWED = 'PURCHASE_RETURN_NOT_ALLOWED',
  PURCHASE_RETURN_EXCEEDS_RECEIVED = 'PURCHASE_RETURN_EXCEEDS_RECEIVED',

  /**
   * Customers.
   *
   * CUSTOMER_INACTIVE is separate from CUSTOMER_NOT_FOUND for the same reason
   * suppliers separate them: a deactivated customer still exists and their past
   * sales still resolve through them, they just cannot be put on a new one.
   *
   * There is deliberately no CUSTOMER_ALREADY_EXISTS. Customer names are NOT
   * unique — two people really are called the same thing, and refusing the
   * second would be wrong.
   */
  CUSTOMER_NOT_FOUND = 'CUSTOMER_NOT_FOUND',
  CUSTOMER_INACTIVE = 'CUSTOMER_INACTIVE',

  /**
   * Sales.
   *
   * SALE_INVALID_STATUS carries every state-machine refusal — confirming
   * something already confirmed, cancelling something already fulfilled,
   * returning something never fulfilled. Its message names the CURRENT state so
   * the caller can tell "too late" from "too early".
   *
   * There is no SALE_ACCESS_DENIED: a sale in another company answers NOT_FOUND,
   * because every query is company-scoped and a distinct "exists but not yours"
   * would confirm another tenant holds that id.
   *
   * Insufficient stock during fulfilment deliberately reuses the Phase 5
   * INSUFFICIENT_STOCK rather than inventing a sales-specific twin: it is raised
   * by the inventory engine, carries the available quantity in `details`, and
   * clients already handle it.
   */
  SALE_NOT_FOUND = 'SALE_NOT_FOUND',
  SALE_INVALID_STATUS = 'SALE_INVALID_STATUS',
  SALE_EMPTY = 'SALE_EMPTY',
  SALE_ITEM_DUPLICATE = 'SALE_ITEM_DUPLICATE',
  SALE_NUMBER_EXISTS = 'SALE_NUMBER_EXISTS',

  /* --- Reporting (Phase 8). Served by the reports module. ---------------- */
  /**
   * The requested period cannot mean anything: reversed, empty, unparseable, or
   * longer than the cap.
   *
   * ONE CODE for the whole family, with the specifics in `details`. A reversed
   * range and an over-long one are the same kind of mistake from the client's
   * point of view — the range needs fixing — and splitting them would give the
   * mobile app two messages to write for one correction.
   *
   * There is no REPORT_NOT_FOUND and no REPORT_ACCESS_DENIED. Reports are
   * projections, not resources: an empty period is a legitimate answer of zero,
   * not a missing thing, and an unauthorised caller is stopped by
   * PERMISSION_DENIED before any handler runs.
   */
  REPORT_INVALID_RANGE = 'REPORT_INVALID_RANGE',
  /**
   * A grouping, sort key or filter value that is not on the allowlist.
   *
   * Its own code rather than VALIDATION_ERROR because it is the refusal that
   * matters most in a reporting API: every one of these parameters ends up
   * inside an aggregation stage, so "not on the list" is a security answer as
   * much as a validation one.
   */
  REPORT_INVALID_GROUPING = 'REPORT_INVALID_GROUPING',
}

const STATUS_TO_ERROR_CODE: ReadonlyMap<number, ErrorCode> = new Map<number, ErrorCode>([
  [HttpStatus.BAD_REQUEST, ErrorCode.BAD_REQUEST],
  [HttpStatus.UNAUTHORIZED, ErrorCode.UNAUTHORIZED],
  [HttpStatus.FORBIDDEN, ErrorCode.FORBIDDEN],
  [HttpStatus.NOT_FOUND, ErrorCode.NOT_FOUND],
  [HttpStatus.CONFLICT, ErrorCode.CONFLICT],
  [HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.UNPROCESSABLE_ENTITY],
  [HttpStatus.TOO_MANY_REQUESTS, ErrorCode.RATE_LIMITED],
  [HttpStatus.INTERNAL_SERVER_ERROR, ErrorCode.INTERNAL_SERVER_ERROR],
  [HttpStatus.BAD_GATEWAY, ErrorCode.SERVICE_UNAVAILABLE],
  [HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.SERVICE_UNAVAILABLE],
  [HttpStatus.GATEWAY_TIMEOUT, ErrorCode.SERVICE_UNAVAILABLE],
]);

/**
 * Maps an HTTP status onto its canonical {@link ErrorCode}.
 * Unmapped 5xx collapse to INTERNAL_SERVER_ERROR, unmapped 4xx to BAD_REQUEST;
 * anything outside the error range is treated as a server fault because a
 * non-error status should never have reached the exception filter.
 */
export function httpStatusToErrorCode(status: number): ErrorCode {
  const mapped = STATUS_TO_ERROR_CODE.get(status);
  if (mapped !== undefined) {
    return mapped;
  }
  if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
    return ErrorCode.INTERNAL_SERVER_ERROR;
  }
  if (status >= HttpStatus.BAD_REQUEST) {
    return ErrorCode.BAD_REQUEST;
  }
  return ErrorCode.INTERNAL_SERVER_ERROR;
}
