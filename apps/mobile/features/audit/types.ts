import { z } from 'zod';

import { paginationMetaSchema } from '@/features/catalog/types';

/**
 * Wire shapes for `/api/v1/audit-logs`.
 *
 * Schema first, type second: the network is the one boundary where TypeScript's
 * guarantees stop, so every payload is parsed rather than asserted.
 *
 * ============ THE VALUES ARE THE SERVER'S, VERBATIM ============
 * UPPERCASE, matching `AuditAction` and `AuditTargetType` on the server and
 * every other domain enum that crosses this wire. There is no case conversion
 * anywhere in this app, deliberately — a translation layer is a second
 * vocabulary, and the moment one exists somebody writes a comparison against
 * the wrong one.
 *
 * Phase 12 shipped `stockState` lowercase against an uppercase server and every
 * real response failed to parse; nothing caught it because the screen specs
 * mock the transport, so the schemas were never handed a payload.
 * `wire-contract.spec.ts` in this folder parses the literal strings the server
 * documents, which is the test that would have.
 * ==============================================================
 */

export { paginationMetaSchema };

/**
 * What happened. Mirrors the server's `AuditAction` exactly.
 *
 * A CLOSED enum, unlike the notification reference type which is deliberately
 * open. The difference is what a wrong value would mean: a notification the app
 * has never heard of should still render, because the alert itself is the
 * point. An audit record whose action is unknown cannot be rendered honestly —
 * there is no label for it, no icon, and no way to say what happened — and
 * showing "unknown event" in an audit trail is worse than showing an error,
 * because it looks like a fact.
 */
export const auditActionSchema = z.enum([
  'COMPANY_CREATED',
  'COMPANY_UPDATED',

  'MEMBER_ADDED',
  'MEMBER_ROLE_CHANGED',
  'MEMBER_DEACTIVATED',
  'MEMBER_REACTIVATED',
  'MEMBER_PASSWORD_RESET',
  'MEMBER_REMOVED',

  'CATEGORY_CREATED',
  'CATEGORY_UPDATED',
  'CATEGORY_DEACTIVATED',
  'CATEGORY_REACTIVATED',

  'BRAND_CREATED',
  'BRAND_UPDATED',
  'BRAND_DEACTIVATED',
  'BRAND_REACTIVATED',

  'PRODUCT_CREATED',
  'PRODUCT_UPDATED',
  'PRODUCT_DEACTIVATED',
  'PRODUCT_REACTIVATED',

  'VARIANT_CREATED',
  'VARIANT_UPDATED',
  'VARIANT_DEACTIVATED',
  'VARIANT_REACTIVATED',

  'INVENTORY_STOCK_IN',
  'INVENTORY_STOCK_OUT',
  'INVENTORY_TRANSFER',
  'INVENTORY_ADJUSTMENT',
  /** Legacy: written before returns were split by direction. */
  'INVENTORY_RETURN',
  'INVENTORY_SALES_RETURN',
  'INVENTORY_PURCHASE_RETURN',
  'INVENTORY_REORDER_SETTINGS_UPDATED',

  'SUPPLIER_CREATED',
  'SUPPLIER_UPDATED',
  'SUPPLIER_DEACTIVATED',
  'SUPPLIER_REACTIVATED',

  'PURCHASE_CREATED',
  'PURCHASE_SUBMITTED',
  'PURCHASE_CANCELLED',
  'PURCHASE_RECEIVED',
  'PURCHASE_RETURNED',

  'CUSTOMER_CREATED',
  'CUSTOMER_UPDATED',
  'CUSTOMER_DEACTIVATED',
  'CUSTOMER_REACTIVATED',

  'SALE_CREATED',
  'SALE_CONFIRMED',
  'SALE_CANCELLED',
  'SALE_FULFILLED',
  'SALE_RETURNED',
]);

export type AuditAction = z.infer<typeof auditActionSchema>;

/** What kind of thing it happened to. Mirrors the server's `AuditTargetType`. */
export const auditTargetTypeSchema = z.enum([
  'COMPANY',
  'MEMBERSHIP',
  'CATEGORY',
  'BRAND',
  'PRODUCT',
  'VARIANT',
  'INVENTORY',
  'SUPPLIER',
  'PURCHASE_ORDER',
  'CUSTOMER',
  'SALE',
]);

export type AuditTargetType = z.infer<typeof auditTargetTypeSchema>;

/** Whether a person or the server caused it. Mirrors `AuditActorType`. */
export const auditActorTypeSchema = z.enum(['USER', 'SYSTEM']);

export type AuditActorType = z.infer<typeof auditActorTypeSchema>;

/** Mirrors the server's `CompanyRole`. */
export const auditActorRoleSchema = z.enum(['ADMIN', 'MANAGER', 'STAFF']);

export const auditActorSchema = z.object({
  /** Null for a system event. */
  id: z.string().nullable(),
  /**
   * The name AS IT WAS when the event happened — a snapshot, not a lookup.
   * Null for a system event, which the UI renders as "System".
   */
  name: z.string().nullable(),
  role: auditActorRoleSchema.nullable(),
  type: auditActorTypeSchema,
});

export const auditLogSchema = z.object({
  id: z.string().min(1),
  action: auditActionSchema,
  /** One readable sentence. This is what the feed shows and search matches. */
  summary: z.string(),
  actor: auditActorSchema,
  targetType: auditTargetTypeSchema,
  targetId: z.string().nullable(),
  /** Correlates with the API logs. Shown on the detail screen, never hidden. */
  requestId: z.string().nullable(),
  /**
   * Only what the server deliberately stored.
   *
   * `unknown` values rather than a shape, because the useful keys differ per
   * action and pinning them would mean a schema change every time an event
   * learns a new fact. The DETAIL SCREEN is what keeps this honest: it renders
   * a known list of keys with proper labels and ignores the rest, rather than
   * walking an arbitrary object tree onto the screen. See `audit-metadata.ts`.
   */
  metadata: z.record(z.string(), z.unknown()).nullable(),
  /** UTC, ISO-8601. Rendered in the device's timezone. */
  createdAt: z.string(),
});

export type AuditActor = z.infer<typeof auditActorSchema>;
export type AuditLog = z.infer<typeof auditLogSchema>;

/* -------------------------------------------------------------------------- */
/* Labels                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The words a person reads. Mirrors `AUDIT_ACTION_LABEL` on the server.
 *
 * Duplicated rather than fetched, on purpose: a label is presentation, it
 * changes with the app's wording rather than with the API's, and one round trip
 * to learn how to spell "Sale fulfilled" would be a request made on every cold
 * start for a value that is already known.
 */
export const AUDIT_ACTION_LABEL: Readonly<Record<AuditAction, string>> = {
  COMPANY_CREATED: 'Company created',
  COMPANY_UPDATED: 'Company updated',

  MEMBER_ADDED: 'Member added',
  MEMBER_ROLE_CHANGED: 'Member role changed',
  MEMBER_DEACTIVATED: 'Member deactivated',
  MEMBER_REACTIVATED: 'Member reactivated',
  MEMBER_PASSWORD_RESET: 'Member password reset',
  MEMBER_REMOVED: 'Member removed',

  CATEGORY_CREATED: 'Category created',
  CATEGORY_UPDATED: 'Category updated',
  CATEGORY_DEACTIVATED: 'Category deactivated',
  CATEGORY_REACTIVATED: 'Category reactivated',

  BRAND_CREATED: 'Brand created',
  BRAND_UPDATED: 'Brand updated',
  BRAND_DEACTIVATED: 'Brand deactivated',
  BRAND_REACTIVATED: 'Brand reactivated',

  PRODUCT_CREATED: 'Product created',
  PRODUCT_UPDATED: 'Product updated',
  PRODUCT_DEACTIVATED: 'Product deactivated',
  PRODUCT_REACTIVATED: 'Product reactivated',

  VARIANT_CREATED: 'Variant created',
  VARIANT_UPDATED: 'Variant updated',
  VARIANT_DEACTIVATED: 'Variant deactivated',
  VARIANT_REACTIVATED: 'Variant reactivated',

  INVENTORY_STOCK_IN: 'Stock in',
  INVENTORY_STOCK_OUT: 'Stock out',
  INVENTORY_TRANSFER: 'Stock transferred',
  INVENTORY_ADJUSTMENT: 'Stock adjusted',
  INVENTORY_RETURN: 'Stock returned',
  INVENTORY_SALES_RETURN: 'Sales return',
  INVENTORY_PURCHASE_RETURN: 'Purchase return',
  INVENTORY_REORDER_SETTINGS_UPDATED: 'Reorder settings updated',

  SUPPLIER_CREATED: 'Supplier created',
  SUPPLIER_UPDATED: 'Supplier updated',
  SUPPLIER_DEACTIVATED: 'Supplier deactivated',
  SUPPLIER_REACTIVATED: 'Supplier reactivated',

  PURCHASE_CREATED: 'Purchase order created',
  PURCHASE_SUBMITTED: 'Purchase order submitted',
  PURCHASE_CANCELLED: 'Purchase order cancelled',
  PURCHASE_RECEIVED: 'Purchase received',
  PURCHASE_RETURNED: 'Purchase returned',

  CUSTOMER_CREATED: 'Customer created',
  CUSTOMER_UPDATED: 'Customer updated',
  CUSTOMER_DEACTIVATED: 'Customer deactivated',
  CUSTOMER_REACTIVATED: 'Customer reactivated',

  SALE_CREATED: 'Sale created',
  SALE_CONFIRMED: 'Sale confirmed',
  SALE_CANCELLED: 'Sale cancelled',
  SALE_FULFILLED: 'Sale fulfilled',
  SALE_RETURNED: 'Sale returned',
};

export const AUDIT_TARGET_LABEL: Readonly<Record<AuditTargetType, string>> = {
  COMPANY: 'Company',
  MEMBERSHIP: 'Member',
  CATEGORY: 'Category',
  BRAND: 'Brand',
  PRODUCT: 'Product',
  VARIANT: 'Variant',
  INVENTORY: 'Stock position',
  SUPPLIER: 'Supplier',
  PURCHASE_ORDER: 'Purchase order',
  CUSTOMER: 'Customer',
  SALE: 'Sale',
};

/**
 * The filter list, grouped the way somebody investigating actually thinks.
 *
 * NOT every action — forty-five chips is not a filter, it is a second problem.
 * An investigation starts from a KIND of activity ("show me the stock
 * corrections", "show me who changed people's access"), which is what the
 * server's `targetType` filter answers, and the few individual actions below
 * are the ones people ask for by name.
 */
export const AUDIT_TARGET_OPTIONS: readonly AuditTargetType[] = [
  'INVENTORY',
  'SALE',
  'PURCHASE_ORDER',
  'PRODUCT',
  'MEMBERSHIP',
  'SUPPLIER',
  'CUSTOMER',
];

export const AUDIT_ACTION_OPTIONS: readonly AuditAction[] = [
  'INVENTORY_ADJUSTMENT',
  'INVENTORY_TRANSFER',
  'INVENTORY_REORDER_SETTINGS_UPDATED',
  'MEMBER_ROLE_CHANGED',
  'MEMBER_REMOVED',
  'SALE_FULFILLED',
  'SALE_CANCELLED',
  'SALE_RETURNED',
  'PURCHASE_RECEIVED',
  'PURCHASE_RETURNED',
  'PURCHASE_CANCELLED',
];

/* -------------------------------------------------------------------------- */
/* Filters                                                                    */
/* -------------------------------------------------------------------------- */

/** The ranges the screen offers. Resolved to instants by `rangeStart`. */
export const AUDIT_RANGES = ['all', 'today', 'week', 'month'] as const;

export type AuditRange = (typeof AUDIT_RANGES)[number];

export const AUDIT_RANGE_LABEL: Readonly<Record<AuditRange, string>> = {
  all: 'All time',
  today: 'Today',
  week: '7 days',
  month: '30 days',
};

/**
 * What the audit screen can narrow by. Component state, not a store — these
 * belong to one screen and mean nothing outside it.
 */
export interface AuditFilters {
  search: string;
  action: AuditAction | null;
  targetType: AuditTargetType | null;
  actorId: string | null;
  range: AuditRange;
}

export const EMPTY_AUDIT_FILTERS: AuditFilters = {
  search: '',
  action: null,
  targetType: null,
  actorId: null,
  range: 'all',
};

/**
 * How many filters are applied, ignoring search.
 *
 * Search has its own visible input, so counting it would leave the filter
 * button permanently badged while somebody types.
 */
export function countActiveAuditFilters(filters: AuditFilters): number {
  return (
    [filters.action, filters.targetType, filters.actorId].filter((value) => value !== null).length +
    (filters.range === 'all' ? 0 : 1)
  );
}
