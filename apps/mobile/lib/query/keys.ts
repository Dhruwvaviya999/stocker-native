/**
 * Query-key factory.
 *
 * Phase 1 only has a health probe, but the shape is the contract every feature
 * module follows: a `all` root tuple that invalidates the whole domain, then
 * progressively narrower tuples built from it. Feature modules add their own
 * file and re-export through `queryKeys`, e.g.
 *
 *   const root = ['products'] as const;
 *   export const productKeys = {
 *     all: root,
 *     lists: () => [...root, 'list'] as const,
 *     list: (filters: ProductFilters) => [...root, 'list', filters] as const,
 *     details: () => [...root, 'detail'] as const,
 *     detail: (id: string) => [...root, 'detail', id] as const,
 *   } as const;
 *
 * Keys are declared outside the object literal so the tuple types stay
 * inferable — a factory that references itself in its own initializer falls
 * back to `any`.
 */

const authRoot = ['auth'] as const;

export const authKeys = {
  all: authRoot,
  me: () => [...authRoot, 'me'] as const,
} as const;

const companyRoot = ['companies'] as const;

/**
 * Company-scoped keys carry the company id.
 *
 * Not decoration — it is what stops a switch from briefly rendering the
 * previous tenant's people under the new company's name. A different company is
 * a different cache entry, so there is nothing stale to show.
 */
export const companyKeys = {
  all: companyRoot,
  members: (companyId: string) => [...companyRoot, companyId, 'members'] as const,
  /** Every company on the platform (SUPER_ADMIN). Not scoped to one company. */
  platform: () => [...companyRoot, 'platform'] as const,
} as const;

const catalogRoot = ['catalog'] as const;

/**
 * Catalog keys, all scoped by company id.
 *
 * The company is part of every key for the same reason it is part of every
 * server-side filter: switching company must read a different cache entry, not
 * briefly render the previous tenant's products under the new company's name.
 * `useSelectCompany` also clears the cache, so this is belt and braces — but a
 * key that cannot collide is the cheaper of the two guarantees.
 *
 * The `products.list` key carries the filter object, so changing a filter is a
 * new entry rather than a refetch of the old one, and going back to a previous
 * filter is instant.
 */
export const catalogKeys = {
  all: catalogRoot,
  categories: (companyId: string) => [...catalogRoot, companyId, 'categories'] as const,
  categoryList: (companyId: string, search: string) =>
    [...catalogRoot, companyId, 'categories', { search }] as const,
  brands: (companyId: string) => [...catalogRoot, companyId, 'brands'] as const,
  brandList: (companyId: string, search: string) =>
    [...catalogRoot, companyId, 'brands', { search }] as const,
  products: (companyId: string) => [...catalogRoot, companyId, 'products'] as const,
  productList: (companyId: string, filters: unknown) =>
    [...catalogRoot, companyId, 'products', 'list', filters] as const,
  productDetail: (companyId: string, productId: string) =>
    [...catalogRoot, companyId, 'products', 'detail', productId] as const,
} as const;

const inventoryRoot = ['inventory'] as const;

/**
 * Inventory keys, all scoped by company id for the same reason the catalog's
 * are: a switch must read a different cache entry, never briefly render the
 * previous tenant's stock levels under the new company's name.
 *
 * `positions` is separate from `lists` on purpose. A stock operation changes
 * one variant's positions and every list that variant could appear in, but it
 * leaves the other variants' positions untouched — keeping them apart is what
 * lets an operation invalidate precisely, instead of refetching the whole
 * inventory screen because one number moved.
 */
export const inventoryKeys = {
  all: inventoryRoot,
  company: (companyId: string) => [...inventoryRoot, companyId] as const,
  lists: (companyId: string) => [...inventoryRoot, companyId, 'list'] as const,
  list: (companyId: string, filters: unknown) =>
    [...inventoryRoot, companyId, 'list', filters] as const,
  detail: (companyId: string, inventoryId: string) =>
    [...inventoryRoot, companyId, 'detail', inventoryId] as const,
  details: (companyId: string) => [...inventoryRoot, companyId, 'detail'] as const,
  positions: (companyId: string, variantId: string) =>
    [...inventoryRoot, companyId, 'positions', variantId] as const,
  movements: (companyId: string) => [...inventoryRoot, companyId, 'movements'] as const,
  movementList: (companyId: string, filters: unknown) =>
    [...inventoryRoot, companyId, 'movements', filters] as const,
  /**
   * The low-stock screen (Phase 12).
   *
   * UNDER `lists` rather than beside it, so `invalidateQueries(lists(company))`
   * — which every stock operation already calls — refreshes it too. A movement
   * that empties a shelf must not leave the low-stock screen showing the shelf
   * as healthy, and remembering to invalidate a second key is exactly the kind
   * of thing that gets forgotten.
   */
  lowStock: (companyId: string, filters: unknown) =>
    [...inventoryRoot, companyId, 'list', 'low-stock', filters] as const,
  /**
   * One position's own ledger (Phase 13).
   *
   * UNDER `movements` rather than under `detail`, so a stock operation — which
   * already invalidates the movement subtree — refreshes it without a third
   * key having to be remembered. A history that did not update after the
   * operation that just appended to it would be the most obviously broken
   * screen in the app.
   */
  positionMovements: (companyId: string, inventoryId: string, filters: unknown) =>
    [...inventoryRoot, companyId, 'movements', 'position', inventoryId, filters] as const,
  /**
   * Transfer records. UNDER `movements` for the same reason as the position
   * history: every stock operation already invalidates that subtree, and it
   * stays out of the offline cache like the rest of the ledger.
   */
  transfers: (companyId: string, filters: unknown) =>
    [...inventoryRoot, companyId, 'movements', 'transfers', filters] as const,
  transfer: (companyId: string, transferId: string) =>
    [...inventoryRoot, companyId, 'movements', 'transfer', transferId] as const,
} as const;

const purchasingRoot = ['purchasing'] as const;

/**
 * Supplier and purchase-order keys, all scoped by company id.
 *
 * `suppliers` and `orders` are separate subtrees so a purchase mutation can
 * invalidate orders without discarding the supplier list, which has not changed.
 * Receiving reaches further — into inventory — and that crossing is deliberate
 * and narrow; see `invalidateAfterReceive`.
 */
export const purchasingKeys = {
  all: purchasingRoot,
  company: (companyId: string) => [...purchasingRoot, companyId] as const,

  suppliers: (companyId: string) => [...purchasingRoot, companyId, 'suppliers'] as const,
  supplierList: (companyId: string, filters: unknown) =>
    [...purchasingRoot, companyId, 'suppliers', 'list', filters] as const,
  supplierDetail: (companyId: string, supplierId: string) =>
    [...purchasingRoot, companyId, 'suppliers', 'detail', supplierId] as const,

  orders: (companyId: string) => [...purchasingRoot, companyId, 'orders'] as const,
  orderLists: (companyId: string) => [...purchasingRoot, companyId, 'orders', 'list'] as const,
  orderList: (companyId: string, filters: unknown) =>
    [...purchasingRoot, companyId, 'orders', 'list', filters] as const,
  orderDetail: (companyId: string, orderId: string) =>
    [...purchasingRoot, companyId, 'orders', 'detail', orderId] as const,
  receipts: (companyId: string, orderId: string) =>
    [...purchasingRoot, companyId, 'orders', 'receipts', orderId] as const,
  returns: (companyId: string, orderId: string) =>
    [...purchasingRoot, companyId, 'orders', 'returns', orderId] as const,
} as const;

const salesRoot = ['sales'] as const;

/**
 * Customer and sale keys, all scoped by company id.
 *
 * `customers` and `orders` are separate subtrees for the same reason purchasing
 * splits them: confirming a sale must not discard the customer list, which has
 * not changed.
 *
 * `customerSales` sits under the CUSTOMER subtree even though it lists sales,
 * because that is the thing a customer mutation invalidates. Fulfilment reaches
 * further still — into inventory — and that crossing is deliberate and narrow;
 * see `invalidateAfterStockEvent`.
 */
export const salesKeys = {
  all: salesRoot,
  company: (companyId: string) => [...salesRoot, companyId] as const,

  customers: (companyId: string) => [...salesRoot, companyId, 'customers'] as const,
  customerList: (companyId: string, filters: unknown) =>
    [...salesRoot, companyId, 'customers', 'list', filters] as const,
  customerDetail: (companyId: string, customerId: string) =>
    [...salesRoot, companyId, 'customers', 'detail', customerId] as const,
  customerSales: (companyId: string, customerId: string) =>
    [...salesRoot, companyId, 'customers', 'sales', customerId] as const,

  orders: (companyId: string) => [...salesRoot, companyId, 'orders'] as const,
  orderLists: (companyId: string) => [...salesRoot, companyId, 'orders', 'list'] as const,
  orderList: (companyId: string, filters: unknown) =>
    [...salesRoot, companyId, 'orders', 'list', filters] as const,
  orderDetail: (companyId: string, saleId: string) =>
    [...salesRoot, companyId, 'orders', 'detail', saleId] as const,
} as const;

const reportsRoot = ['reports'] as const;

/**
 * Reporting keys: company, then report, then the period and any filters.
 *
 * THE PERIOD IS PART OF THE KEY, always. Two periods are two different answers
 * to the same question, and a cache that ignored the range would show September
 * under an August heading — the kind of wrong that looks entirely plausible. The
 * range is stringified from its two instants rather than from the preset it came
 * from, so "last 30 days" resolved yesterday and today are correctly separate
 * entries, and two presets that happen to resolve identically correctly share
 * one.
 *
 * `company` groups everything a mutation might invalidate. `family` narrows that
 * to one report, which is what mutations actually use: fulfilling a sale
 * invalidates the sales and activity families and leaves the purchase reports
 * alone. See `invalidateReportsAfter`.
 */
export const reportKeys = {
  all: reportsRoot,
  company: (companyId: string) => [...reportsRoot, companyId] as const,
  family: (companyId: string, report: string) => [...reportsRoot, companyId, report] as const,
  view: (companyId: string, report: string, scope: unknown) =>
    [...reportsRoot, companyId, report, scope] as const,
} as const;

const scannerRoot = ['scanner'] as const;

/**
 * Barcode lookups (Phase 9).
 *
 * ITS OWN ROOT rather than a member of `catalogKeys`, so the short-lived scan
 * cache can be discarded on its own. A scan result is a snapshot of one item
 * taken while somebody stood in front of it; it has none of the lifetime of a
 * product list, and burying it under the catalog root would mean every catalog
 * invalidation swept it away — or, worse, that clearing scans invalidated the
 * catalog.
 *
 * Keyed by company AND barcode. The company segment is what stops a lookup
 * cached in one tenant being served to another after a company switch — the
 * same printed code legitimately means different things in different companies.
 */
export const scannerKeys = {
  all: scannerRoot,
  company: (companyId: string) => [...scannerRoot, companyId] as const,
  barcode: (companyId: string, barcode: string) =>
    [...scannerRoot, companyId, 'barcode', barcode] as const,
} as const;

const notificationRoot = ['notifications'] as const;

/**
 * Notification-centre keys.
 *
 * SCOPED BY COMPANY, like everything else, because the server scopes the
 * notifications themselves by company: an alert raised in one shop must not
 * appear — or be counted in a badge — while somebody is working in another.
 *
 * `preferences` is the exception and carries NO company: push preferences
 * belong to the person, not to a membership, which is how the server stores
 * them. Keying them by company would make one user look like several and would
 * re-fetch the same row on every switch.
 */
export const notificationKeys = {
  all: notificationRoot,
  company: (companyId: string) => [...notificationRoot, companyId] as const,
  lists: (companyId: string) => [...notificationRoot, companyId, 'list'] as const,
  list: (companyId: string, filters: unknown) =>
    [...notificationRoot, companyId, 'list', filters] as const,
  unreadCount: (companyId: string) => [...notificationRoot, companyId, 'unread-count'] as const,
  preferences: () => [...notificationRoot, 'preferences'] as const,
} as const;

const healthRoot = ['health'] as const;

export const healthKeys = {
  all: healthRoot,
  status: () => [...healthRoot, 'status'] as const,
} as const;

const auditRoot = ['audit'] as const;

/**
 * Audit keys, scoped by company id like every other company-owned domain.
 *
 * ============ AND DELIBERATELY NOT PERSISTED ============
 * `audit` is absent from `PERSISTED_ROOTS` in `lib/query/persist.ts`, which is
 * an allow-list — so this root never reaches disk without somebody adding it
 * on purpose. That is the intended outcome, not an oversight.
 *
 * The reason is what the data IS. An audit feed names people and what they did:
 * who corrected a count, whose access was revoked, who cancelled an order. A
 * device left on a counter, or lost, should not carry a copy of that in
 * AsyncStorage days after the app was last opened. Section 49.
 *
 * The cost is that the screen is empty without a network, and that is the right
 * trade: an audit trail is a thing you consult deliberately, not a thing you
 * need to read in a stockroom with no signal.
 * =======================================================
 */
export const auditKeys = {
  all: auditRoot,
  company: (companyId: string) => [...auditRoot, companyId] as const,
  lists: (companyId: string) => [...auditRoot, companyId, 'list'] as const,
  list: (companyId: string, filters: unknown) =>
    [...auditRoot, companyId, 'list', filters] as const,
  detail: (companyId: string, auditId: string) =>
    [...auditRoot, companyId, 'detail', auditId] as const,
} as const;

export const queryKeys = {
  auth: authKeys,
  audit: auditKeys,
  companies: companyKeys,
  catalog: catalogKeys,
  inventory: inventoryKeys,
  notifications: notificationKeys,
  purchasing: purchasingKeys,
  reports: reportKeys,
  sales: salesKeys,
  scanner: scannerKeys,
  health: healthKeys,
} as const;

export type AuditKeys = typeof auditKeys;

export type AuthKeys = typeof authKeys;
export type AuthMeKey = ReturnType<typeof authKeys.me>;

export type CatalogKeys = typeof catalogKeys;

export type InventoryKeys = typeof inventoryKeys;

export type NotificationKeys = typeof notificationKeys;

export type PurchasingKeys = typeof purchasingKeys;

export type ReportKeys = typeof reportKeys;

export type SalesKeys = typeof salesKeys;

export type CompanyKeys = typeof companyKeys;
export type CompanyMembersKey = ReturnType<typeof companyKeys.members>;

export type ScannerKeys = typeof scannerKeys;
export type ScannerBarcodeKey = ReturnType<typeof scannerKeys.barcode>;

export type HealthKeys = typeof healthKeys;
export type HealthStatusKey = ReturnType<typeof healthKeys.status>;
