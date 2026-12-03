/**
 * Every action the audit trail can record.
 *
 * ==================== WHAT BELONGS HERE ====================
 * An entry exists only if some code path in this application actually emits it.
 * A vocabulary padded with events nobody writes is worse than a short one: a
 * filter offers `SALE_RETURNED`, an investigator selects it, gets nothing back,
 * and cannot tell "it never happened" from "we never recorded it".
 *
 * So this list is deliberately shorter than the set of things one could imagine
 * auditing. What is absent, and why, is documented in `docs/audit.md`.
 *
 * ==================== HOW THEY ARE NAMED ====================
 * `SUBJECT_PASTTENSEVERB`, describing what HAPPENED in the business, never how
 * the code did it. `SALE_FULFILLED`, not `SALES_SERVICE_UPDATE_ONE`;
 * `MEMBER_ROLE_CHANGED`, not `PATCH_MEMBERSHIP`. The reader of an audit trail is
 * a person asking who did what, and quite possibly not a programmer.
 *
 * Past tense is load-bearing rather than stylistic: every record in this
 * collection describes something that already committed. There is no
 * `SALE_FULFILLING`, and an event whose operation failed is never written at
 * all. See section 16 and `AuditService.record`.
 *
 * ==================== VALUES ARE A WIRE CONTRACT ====================
 * They reach the mobile client verbatim in the audit feed and are pinned there
 * by `wire-contract.spec.ts`. Never rename a member; only add.
 */
export enum AuditAction {
  /* --- Company administration ------------------------------------------- */
  COMPANY_CREATED = 'COMPANY_CREATED',
  COMPANY_UPDATED = 'COMPANY_UPDATED',

  /* --- Membership administration ---------------------------------------- */
  MEMBER_ADDED = 'MEMBER_ADDED',
  MEMBER_ROLE_CHANGED = 'MEMBER_ROLE_CHANGED',
  MEMBER_DEACTIVATED = 'MEMBER_DEACTIVATED',
  MEMBER_REACTIVATED = 'MEMBER_REACTIVATED',
  MEMBER_REMOVED = 'MEMBER_REMOVED',
  MEMBER_PASSWORD_RESET = 'MEMBER_PASSWORD_RESET',

  /* --- Catalog ----------------------------------------------------------- */
  CATEGORY_CREATED = 'CATEGORY_CREATED',
  CATEGORY_UPDATED = 'CATEGORY_UPDATED',
  CATEGORY_DEACTIVATED = 'CATEGORY_DEACTIVATED',
  CATEGORY_REACTIVATED = 'CATEGORY_REACTIVATED',

  BRAND_CREATED = 'BRAND_CREATED',
  BRAND_UPDATED = 'BRAND_UPDATED',
  BRAND_DEACTIVATED = 'BRAND_DEACTIVATED',
  BRAND_REACTIVATED = 'BRAND_REACTIVATED',

  PRODUCT_CREATED = 'PRODUCT_CREATED',
  PRODUCT_UPDATED = 'PRODUCT_UPDATED',
  PRODUCT_DEACTIVATED = 'PRODUCT_DEACTIVATED',
  PRODUCT_REACTIVATED = 'PRODUCT_REACTIVATED',

  VARIANT_CREATED = 'VARIANT_CREATED',
  VARIANT_UPDATED = 'VARIANT_UPDATED',
  VARIANT_DEACTIVATED = 'VARIANT_DEACTIVATED',
  VARIANT_REACTIVATED = 'VARIANT_REACTIVATED',

  /* --- Inventory ---------------------------------------------------------
   *
   * These record that somebody performed a stock OPERATION. They do not
   * describe the stock movement itself — `InventoryMovement` is the ledger, it
   * is authoritative, and duplicating it here would create a second version of
   * the truth that could disagree with the first. See section 13.
   *
   * Stock moved as part of receiving a purchase or fulfilling a sale is NOT
   * recorded here. That work is one business event with one audit record —
   * `PURCHASE_RECEIVED`, `SALE_FULFILLED` — and emitting an inventory event
   * alongside it would report one action twice. See section 53.
   */
  INVENTORY_STOCK_IN = 'INVENTORY_STOCK_IN',
  INVENTORY_STOCK_OUT = 'INVENTORY_STOCK_OUT',
  INVENTORY_TRANSFER = 'INVENTORY_TRANSFER',
  INVENTORY_ADJUSTMENT = 'INVENTORY_ADJUSTMENT',
  /** Legacy: written before returns were split. Kept so old records still read. */
  INVENTORY_RETURN = 'INVENTORY_RETURN',
  INVENTORY_SALES_RETURN = 'INVENTORY_SALES_RETURN',
  INVENTORY_PURCHASE_RETURN = 'INVENTORY_PURCHASE_RETURN',
  /**
   * Who decided when the shop is told it is running out.
   *
   * Worth its own action rather than folding into a generic inventory update:
   * setting every reorder point to zero silences the low-stock alerts across a
   * company, and nothing in the stock ledger records that anybody did it. This
   * is the only place that question has an answer.
   */
  INVENTORY_REORDER_SETTINGS_UPDATED = 'INVENTORY_REORDER_SETTINGS_UPDATED',

  /* --- Purchasing --------------------------------------------------------- */
  SUPPLIER_CREATED = 'SUPPLIER_CREATED',
  SUPPLIER_UPDATED = 'SUPPLIER_UPDATED',
  SUPPLIER_DEACTIVATED = 'SUPPLIER_DEACTIVATED',
  SUPPLIER_REACTIVATED = 'SUPPLIER_REACTIVATED',

  PURCHASE_CREATED = 'PURCHASE_CREATED',
  PURCHASE_SUBMITTED = 'PURCHASE_SUBMITTED',
  PURCHASE_CANCELLED = 'PURCHASE_CANCELLED',
  PURCHASE_RECEIVED = 'PURCHASE_RECEIVED',
  PURCHASE_RETURNED = 'PURCHASE_RETURNED',

  /* --- Sales -------------------------------------------------------------- */
  CUSTOMER_CREATED = 'CUSTOMER_CREATED',
  CUSTOMER_UPDATED = 'CUSTOMER_UPDATED',
  CUSTOMER_DEACTIVATED = 'CUSTOMER_DEACTIVATED',
  CUSTOMER_REACTIVATED = 'CUSTOMER_REACTIVATED',

  SALE_CREATED = 'SALE_CREATED',
  SALE_CONFIRMED = 'SALE_CONFIRMED',
  SALE_CANCELLED = 'SALE_CANCELLED',
  SALE_FULFILLED = 'SALE_FULFILLED',
  SALE_RETURNED = 'SALE_RETURNED',
}

/** For `@IsIn` on the list filter, and for the mobile contract test. */
export const AUDIT_ACTIONS: readonly AuditAction[] = Object.values(AuditAction);

/**
 * Human wording for one action, used to build a summary and to label a filter.
 *
 * Kept beside the enum rather than in a view layer so the vocabulary and its
 * English cannot drift apart, and so a new member is a compile error here until
 * somebody writes the words for it.
 */
export const AUDIT_ACTION_LABEL: Readonly<Record<AuditAction, string>> = {
  [AuditAction.COMPANY_CREATED]: 'Company created',
  [AuditAction.COMPANY_UPDATED]: 'Company updated',

  [AuditAction.MEMBER_ADDED]: 'Member added',
  [AuditAction.MEMBER_ROLE_CHANGED]: 'Member role changed',
  [AuditAction.MEMBER_DEACTIVATED]: 'Member deactivated',
  [AuditAction.MEMBER_REACTIVATED]: 'Member reactivated',
  [AuditAction.MEMBER_REMOVED]: 'Member removed',
  [AuditAction.MEMBER_PASSWORD_RESET]: 'Member password reset',

  [AuditAction.CATEGORY_CREATED]: 'Category created',
  [AuditAction.CATEGORY_UPDATED]: 'Category updated',
  [AuditAction.CATEGORY_DEACTIVATED]: 'Category deactivated',
  [AuditAction.CATEGORY_REACTIVATED]: 'Category reactivated',

  [AuditAction.BRAND_CREATED]: 'Brand created',
  [AuditAction.BRAND_UPDATED]: 'Brand updated',
  [AuditAction.BRAND_DEACTIVATED]: 'Brand deactivated',
  [AuditAction.BRAND_REACTIVATED]: 'Brand reactivated',

  [AuditAction.PRODUCT_CREATED]: 'Product created',
  [AuditAction.PRODUCT_UPDATED]: 'Product updated',
  [AuditAction.PRODUCT_DEACTIVATED]: 'Product deactivated',
  [AuditAction.PRODUCT_REACTIVATED]: 'Product reactivated',

  [AuditAction.VARIANT_CREATED]: 'Variant created',
  [AuditAction.VARIANT_UPDATED]: 'Variant updated',
  [AuditAction.VARIANT_DEACTIVATED]: 'Variant deactivated',
  [AuditAction.VARIANT_REACTIVATED]: 'Variant reactivated',

  [AuditAction.INVENTORY_STOCK_IN]: 'Stock in',
  [AuditAction.INVENTORY_STOCK_OUT]: 'Stock out',
  [AuditAction.INVENTORY_TRANSFER]: 'Stock transferred',
  [AuditAction.INVENTORY_ADJUSTMENT]: 'Stock adjusted',
  [AuditAction.INVENTORY_RETURN]: 'Stock returned',
  [AuditAction.INVENTORY_SALES_RETURN]: 'Sales return',
  [AuditAction.INVENTORY_PURCHASE_RETURN]: 'Purchase return',
  [AuditAction.INVENTORY_REORDER_SETTINGS_UPDATED]: 'Reorder settings updated',

  [AuditAction.SUPPLIER_CREATED]: 'Supplier created',
  [AuditAction.SUPPLIER_UPDATED]: 'Supplier updated',
  [AuditAction.SUPPLIER_DEACTIVATED]: 'Supplier deactivated',
  [AuditAction.SUPPLIER_REACTIVATED]: 'Supplier reactivated',

  [AuditAction.PURCHASE_CREATED]: 'Purchase order created',
  [AuditAction.PURCHASE_SUBMITTED]: 'Purchase order submitted',
  [AuditAction.PURCHASE_CANCELLED]: 'Purchase order cancelled',
  [AuditAction.PURCHASE_RECEIVED]: 'Purchase received',
  [AuditAction.PURCHASE_RETURNED]: 'Purchase returned',

  [AuditAction.CUSTOMER_CREATED]: 'Customer created',
  [AuditAction.CUSTOMER_UPDATED]: 'Customer updated',
  [AuditAction.CUSTOMER_DEACTIVATED]: 'Customer deactivated',
  [AuditAction.CUSTOMER_REACTIVATED]: 'Customer reactivated',

  [AuditAction.SALE_CREATED]: 'Sale created',
  [AuditAction.SALE_CONFIRMED]: 'Sale confirmed',
  [AuditAction.SALE_CANCELLED]: 'Sale cancelled',
  [AuditAction.SALE_FULFILLED]: 'Sale fulfilled',
  [AuditAction.SALE_RETURNED]: 'Sale returned',
};
