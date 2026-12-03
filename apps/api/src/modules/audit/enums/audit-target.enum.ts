/**
 * What kind of thing an audit event happened TO.
 *
 * A closed vocabulary rather than free text, for the same reason the action list
 * is closed: `targetType` is a filter a person selects from a list, and a
 * collection holding `PRODUCT`, `Product` and `product` offers three filters
 * that each return a third of the answer.
 *
 * The pair `(targetType, targetId)` is a soft reference. It is deliberately NOT
 * a Mongoose `ref` and nothing populates it: an audit record has to stay
 * readable after its target is gone, and a join that returns null would turn a
 * historical fact into a blank row. The `summary` on every record is what keeps
 * it readable — see `AuditLog.summary`.
 *
 * Values reach the mobile client verbatim. Never rename; only add.
 */
export enum AuditTargetType {
  COMPANY = 'COMPANY',
  MEMBERSHIP = 'MEMBERSHIP',
  CATEGORY = 'CATEGORY',
  BRAND = 'BRAND',
  PRODUCT = 'PRODUCT',
  VARIANT = 'VARIANT',
  /** A stock POSITION — one variant at one location. */
  INVENTORY = 'INVENTORY',
  SUPPLIER = 'SUPPLIER',
  PURCHASE_ORDER = 'PURCHASE_ORDER',
  CUSTOMER = 'CUSTOMER',
  SALE = 'SALE',
}

export const AUDIT_TARGET_TYPES: readonly AuditTargetType[] = Object.values(AuditTargetType);

export const AUDIT_TARGET_LABEL: Readonly<Record<AuditTargetType, string>> = {
  [AuditTargetType.COMPANY]: 'Company',
  [AuditTargetType.MEMBERSHIP]: 'Member',
  [AuditTargetType.CATEGORY]: 'Category',
  [AuditTargetType.BRAND]: 'Brand',
  [AuditTargetType.PRODUCT]: 'Product',
  [AuditTargetType.VARIANT]: 'Variant',
  [AuditTargetType.INVENTORY]: 'Stock position',
  [AuditTargetType.SUPPLIER]: 'Supplier',
  [AuditTargetType.PURCHASE_ORDER]: 'Purchase order',
  [AuditTargetType.CUSTOMER]: 'Customer',
  [AuditTargetType.SALE]: 'Sale',
};

/**
 * Who caused an event.
 *
 * `USER` carries an actor id; `SYSTEM` does not, and the distinction has to be
 * explicit rather than inferred from a null actor. "Nobody did this, the server
 * did" and "we failed to record who did this" are different facts, and an
 * investigator must be able to tell them apart.
 *
 * Nothing in Phase 14 writes a `SYSTEM` record. Every audited action is a
 * request somebody made. The member exists because the schema has to be able to
 * express a system event honestly the first time one is audited, rather than
 * having a null actor quietly start meaning two things.
 */
export enum AuditActorType {
  USER = 'USER',
  SYSTEM = 'SYSTEM',
}

export const AUDIT_ACTOR_TYPES: readonly AuditActorType[] = Object.values(AuditActorType);
