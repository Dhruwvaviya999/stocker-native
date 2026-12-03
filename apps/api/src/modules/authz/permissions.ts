/**
 * The single source of truth for "who may do what".
 *
 * Every authorisation decision in the application resolves to a permission
 * lookup in this file. Controllers declare what they need with
 * `@RequirePermissions(...)`; nothing anywhere checks a role by hand. Changing
 * what a MANAGER may do is a one-line edit to the matrix below, not a search
 * through controllers.
 *
 * Two independent sources grant permissions, and they must not be confused:
 *
 *   GLOBAL_ROLE_PERMISSIONS   from User.globalRole — platform authority
 *   COMPANY_ROLE_PERMISSIONS  from CompanyMembership.role — authority in ONE company
 *
 * See `resolvePermissions` for how they combine.
 */

import { CompanyRole } from '@/modules/companies/enums/company-role.enum';
import { GlobalRole } from '@/modules/users/enums/global-role.enum';

/**
 * Every permission the application recognises.
 *
 * The product/inventory/purchase/sale/report entries describe modules that do
 * not exist yet. They are declared now on purpose: the matrix below is the
 * thing future phases must not have to redesign, and writing the rows out in
 * full is what makes a later module a matter of adding endpoints rather than
 * re-deciding the authorisation model.
 *
 * Values are a wire contract of sorts — they appear in `/auth/me` so the mobile
 * client can hide actions it cannot perform. Never rename; only add.
 */
export const PERMISSIONS = [
  // --- Platform scope. Granted by globalRole, never by a membership. --------
  /** Create a company and seed its first administrator. */
  'platform:company_create',
  /** Enumerate every company on the platform, membership or not. */
  'platform:company_list',

  // --- Company scope. Granted by a membership in THAT company. -------------
  'company:read',
  'company:update',
  'company:manage_users',

  'user:read',
  'user:create',
  'user:update',
  'user:deactivate',

  // --- Catalog (Phase 4). Served by the categories/brands/products modules.
  'category:read',
  'category:create',
  'category:update',
  'category:delete',

  'brand:read',
  'brand:create',
  'brand:update',
  'brand:delete',

  'product:read',
  'product:create',
  'product:update',
  'product:delete',

  // --- Inventory (Phase 5). Served by the inventory module. ----------------
  /**
   * Split by OPERATION rather than a single `inventory:write`, because the
   * operations carry very different authority. Booking goods in and selling
   * them out is the job; correcting the count to whatever a person says it is,
   * or moving stock between locations, is a supervisory act — and the two
   * should not be grantable together by accident.
   */
  'inventory:read',
  'inventory:history',
  'inventory:stock_in',
  'inventory:stock_out',
  'inventory:adjust',
  'inventory:transfer',
  'inventory:return',
  /**
   * Setting the reorder point and target on a stock position (Phase 12).
   *
   * A SEPARATE permission from `inventory:adjust`, though both are supervisory,
   * because they are wrong in different ways. An adjustment falsifies the count;
   * a reorder policy falsifies the ALARM — set every point to zero and the
   * system goes quiet while the shelves empty, and nothing in the movement
   * ledger records that anybody did it. Distinct entries mean an operator can
   * grant one without the other, and mean the audit question "who silenced the
   * low-stock alerts" has a different answer from "who corrected the count".
   */
  'inventory:reorder_settings',

  // --- Suppliers (Phase 6). Served by the purchasing module. ---------------
  'supplier:read',
  'supplier:create',
  'supplier:update',
  /** Deactivates. Nothing is ever removed — a supplier with history must resolve. */
  'supplier:delete',

  // --- Purchasing (Phase 6). Served by the purchasing module. --------------
  /**
   * Split by OPERATION, like inventory, and for the same reason: these carry
   * very different authority. Drafting a purchase order commits nothing;
   * submitting it is a commercial undertaking to a supplier; RECEIVING it moves
   * real stock.
   *
   * `purchase:receive` is the important one. It is the permission that lets the
   * purchasing module call the inventory engine on the caller's behalf, so it is
   * the single place that authority is granted — see the note on STAFF below.
   */
  'purchase:read',
  'purchase:create',
  'purchase:update',
  'purchase:submit',
  'purchase:cancel',
  'purchase:receive',
  // Sends received goods back to the supplier: moves real stock OUT, so it
  // sits with `purchase:receive` at MANAGER and above, never STAFF.
  'purchase:return',
  'purchase:history',

  // --- Customers (Phase 7). Served by the sales module. --------------------
  'customer:read',
  'customer:create',
  'customer:update',
  /** Deactivates. Nothing is removed — a customer with sales history must resolve. */
  'customer:delete',

  // --- Sales (Phase 7). Served by the sales module. ------------------------
  /**
   * Split by OPERATION, like inventory and purchasing, and for the same reason.
   * Drafting and confirming a sale commit nothing; FULFILLING it moves real
   * stock; CANCELLING and RETURNING undo commercial facts.
   *
   * `sale:fulfill` is the permission that lets the sales module call the
   * inventory engine on the caller's behalf — the single place that authority is
   * granted, exactly as `purchase:receive` is for purchasing.
   */
  'sale:read',
  'sale:create',
  'sale:update',
  'sale:confirm',
  'sale:fulfill',
  'sale:cancel',
  'sale:return',
  'sale:history',

  /**
   * Reporting (Phase 8). Read-only projections of the domains above.
   *
   * `report:read` predates the split and is kept — the header of this file says
   * these values are a wire contract and are never renamed. It now means "may
   * open the reporting surface at all", and every endpoint additionally requires
   * the permission for the domain it reads. Nothing grants `report:read` alone.
   *
   * SPLIT BY DOMAIN rather than by operation, unlike inventory and sales, and
   * for a different reason: every reporting call is a read, so there is no
   * escalation to model. What differs is WHAT IS DISCLOSED. Stock levels and an
   * activity feed are shop-floor facts the people doing the work already see.
   * Company-wide sales value, purchase costs, customer rankings and margins
   * between them are commercial facts, and being able to count stock is not a
   * reason to be shown the takings.
   *
   * That distinction is also enforced INSIDE the dashboard response, not only at
   * its door: see `ReportsController.dashboard`. A caller holding
   * `report:dashboard` without `report:sales` gets the dashboard with the sales
   * money section absent rather than zeroed, because a zero would be a lie.
   */
  'report:read',
  'report:dashboard',
  'report:sales',
  'report:purchases',
  'report:inventory',
  'report:products',
  'report:customers',
  'report:activity',

  /**
   * Reading the audit trail (Phase 14) — who did what, in this company.
   *
   * ============ WHY IT IS NOT FOLDED INTO ANOTHER PERMISSION ============
   * The obvious candidates would have been `company:read` or `report:activity`,
   * and both are wrong in the same way: the audit trail discloses PEOPLE. It
   * names who changed a price, who corrected a count, who cancelled an order,
   * and it keeps naming them after the account is gone. That is a different
   * disclosure from a stock level or a sales total, so it needs its own grant
   * rather than arriving free with one of them.
   *
   * Section 43 places it with MANAGER and ADMIN. STAFF does not hold it: the
   * shop floor does not need a record of its colleagues' actions to do its job,
   * and a trail everyone reads is one nobody is accountable to.
   *
   * There is deliberately no `audit:export`. Nothing exports, so a permission
   * for it would be an authority that grants nothing — see section 43.
   */
  'audit:read',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/** Builds a readonly set, keeping the matrix below readable as plain lists. */
function permissionSet(...permissions: readonly Permission[]): ReadonlySet<Permission> {
  return new Set(permissions);
}

/**
 * STAFF — daily operational work, no administration.
 *
 * Can see the company they belong to and record sales and stock movements.
 * Cannot see the member list and cannot change prices or catalogue structure.
 *
 * Reads the OPERATIONAL reports only — stock, activity, and a dashboard that
 * composes itself from what the caller may see. The commercial summary of the
 * company (sales value, purchase costs, customer rankings) stays with MANAGER;
 * see the reporting block in PERMISSIONS above.
 */
const STAFF_PERMISSIONS = permissionSet(
  'company:read',
  // Reads the catalog to do the job — sells from it, counts against it — but
  // does not shape it.
  'category:read',
  'brand:read',
  'product:read',
  // The shop floor: sees what is in stock, books deliveries in, sells them out.
  // Cannot correct a count, move stock between locations, or accept a return —
  // those need somebody accountable for the decision.
  'inventory:read',
  'inventory:history',
  'inventory:stock_in',
  'inventory:stock_out',
  // Sees who the company buys from, and can look up an order that is arriving.
  // Cannot create one, and — deliberately — cannot RECEIVE one.
  //
  // Note the apparent asymmetry with `inventory:stock_in` above, which STAFF
  // does hold. It is intentional. Booking loose stock in by hand is shop-floor
  // work and is recorded as exactly that. Receiving a purchase order also
  // settles a commercial document: it decides that what the supplier sent
  // matches what was ordered, and closes the order. That is a supervisory
  // judgement, so it needs somebody answerable for it.
  'supplier:read',
  'purchase:read',
  'purchase:history',
  // Selling IS the shop floor's job, so STAFF owns a sale end to end: write it,
  // confirm it, hand the goods over. That is consistent with `inventory:stock_out`
  // above, which STAFF already holds — fulfilling a sale IS selling.
  //
  // What STAFF cannot do is UNDO one. Cancelling a committed sale, or taking
  // goods back, reverses something the business told a customer, and those need
  // somebody answerable.
  'customer:read',
  'customer:create',
  'customer:update',
  'sale:read',
  'sale:create',
  'sale:update',
  'sale:confirm',
  'sale:fulfill',
  'sale:history',
  // The operational half of reporting, and only that half.
  //
  // Someone who counts the shelf and hands goods over needs to see what is in
  // stock, where it is, and what happened today — those are facts they already
  // have in front of them, made easier to read. They do NOT get `report:sales`
  // or `report:purchases`: the company's takings, its supplier costs and its
  // customer rankings are a commercial summary of the whole business, which is
  // the same line the original STAFF comment above draws.
  //
  // The dashboard is included and is safe to include, because it composes
  // itself from the permissions the caller actually holds.
  'report:read',
  'report:dashboard',
  'report:inventory',
  'report:activity',
);

/**
 * MANAGER — runs operations, does not administer the company.
 *
 * Everything STAFF has, plus catalogue and purchasing authority, reports, and
 * visibility of who is in the company. Deliberately NOT `company:update` or
 * `company:manage_users`: a manager who could edit memberships could promote
 * themselves to ADMIN, which would make the distinction meaningless.
 */
const MANAGER_PERMISSIONS = permissionSet(
  ...STAFF_PERMISSIONS,
  'user:read',
  // Owns the catalog day to day: adds products, corrects prices, files them
  // under categories and brands. Cannot delete — removing a catalog entity is
  // the one catalog action that can orphan history, so it stays with ADMIN.
  'category:create',
  'category:update',
  'brand:create',
  'brand:update',
  'product:create',
  'product:update',
  // The three supervisory inventory acts. An adjustment overwrites the recorded
  // count with a human's word, and a transfer moves value between locations —
  // both need somebody answerable, which is why STAFF does not have them.
  'inventory:adjust',
  'inventory:transfer',
  'inventory:return',
  // Who may decide when the shop is told it is running out. Section 39 places
  // this with MANAGER and above: STAFF reads the alerts and acts on them, but
  // cannot turn them off.
  'inventory:reorder_settings',
  // Owns purchasing end to end: keeps the supplier list, raises orders, commits
  // them, cancels them, and receives the goods. Cannot DELETE a supplier —
  // deactivating one is the reversible act, and it stays with ADMIN alongside
  // the other catalog deletions for the same reason.
  'supplier:create',
  'supplier:update',
  'purchase:create',
  'purchase:update',
  'purchase:submit',
  'purchase:cancel',
  'purchase:receive',
  'purchase:return',
  // The two reversals. A cancellation voids an order somebody committed to, and
  // a return puts sold goods back on the shelf — both rewrite what the business
  // told a customer, so neither belongs to the person who made the sale.
  'sale:cancel',
  'sale:return',
  // Who did what. A manager answers for the shift, which means being able to
  // see who corrected a count or cancelled an order — and section 43 places
  // this at MANAGER precisely so the question does not have to go to an ADMIN.
  'audit:read',
  // The commercial half of reporting, on top of the operational half STAFF
  // already holds. With all four, the dashboard composes in full.
  'report:sales',
  'report:purchases',
  'report:products',
  'report:customers',
);

/**
 * ADMIN — full authority inside one company.
 *
 * Everything MANAGER has, plus company settings, member administration and
 * destructive catalogue operations. Still scoped to this company only: an
 * ADMIN of company A has no standing whatsoever in company B.
 */
const ADMIN_PERMISSIONS = permissionSet(
  ...MANAGER_PERMISSIONS,
  'company:update',
  'company:manage_users',
  'user:create',
  'user:update',
  'user:deactivate',
  'category:delete',
  'brand:delete',
  'product:delete',
  'supplier:delete',
  'customer:delete',
);

/** Company-scoped grants. Reached only through an active membership. */
export const COMPANY_ROLE_PERMISSIONS: Readonly<Record<CompanyRole, ReadonlySet<Permission>>> = {
  [CompanyRole.STAFF]: STAFF_PERMISSIONS,
  [CompanyRole.MANAGER]: MANAGER_PERMISSIONS,
  [CompanyRole.ADMIN]: ADMIN_PERMISSIONS,
};

/**
 * Platform-scoped grants, from the user's global role.
 *
 * MEMBER holds nothing at all — an ordinary account's entire authority comes
 * from its memberships, so a user with no membership can do nothing beyond
 * reading their own profile.
 */
export const GLOBAL_ROLE_PERMISSIONS: Readonly<Record<GlobalRole, ReadonlySet<Permission>>> = {
  [GlobalRole.SUPER_ADMIN]: permissionSet('platform:company_create', 'platform:company_list'),
  [GlobalRole.MEMBER]: permissionSet(),
};

/**
 * What a SUPER_ADMIN may do inside a company they are NOT a member of.
 *
 * This is the one deliberate crossing of the tenant boundary in the system, so
 * it is written as an explicit list rather than a bypass, and kept as small as
 * the platform's two real obligations require:
 *
 *   company:read         support needs to confirm a company exists and its state
 *   company:manage_users a company that has lost its last administrator would
 *                        otherwise be permanently unadministrable
 *
 * Everything else is absent by design. A SUPER_ADMIN cannot edit a company's
 * details, and the inventory, sales, purchasing and REPORTING modules are not
 * readable this way — a platform operator has no business reading a tenant's
 * commercial data, and a dashboard is that data at its most concentrated. There
 * is deliberately no reporting bypass: a platform operator who needs a
 * company's numbers must be given a real membership, which that company's
 * administrators can see in the member list.
 * To do more, they must be given a real membership, which is visible to that
 * company's administrators in the member list.
 */
export const SUPER_ADMIN_COMPANY_PERMISSIONS: ReadonlySet<Permission> = permissionSet(
  'company:read',
  'company:manage_users',
);

/*
 * `audit:read` is NOT in the set above, and that is section 43 taken literally:
 * there is no global audit bypass.
 *
 * The reasoning is the same as for the reporting modules, only sharper. A
 * company's audit trail is the record of what its people did; a platform
 * operator who could read it without anyone in that company being able to see
 * that they can is exactly the unaccountable watching an audit system exists to
 * prevent. A SUPER_ADMIN who genuinely needs it is given a real membership,
 * which appears in that company's member list — and their own actions are then
 * recorded in the same trail under their own name, which is section 6.
 */

export interface PermissionSources {
  globalRole: GlobalRole;
  /** The role from an ACTIVE membership in the company being acted on, if any. */
  companyRole?: CompanyRole | undefined;
  /** True when a company context was resolved for this request. */
  hasCompanyContext: boolean;
}

/**
 * Resolves the effective permission set for one request.
 *
 * Computed per request from the database rather than read from the token: a
 * revoked membership or a demoted role must take effect on the very next call,
 * and permissions in a JWT would stay valid until it expired.
 */
export function resolvePermissions(sources: PermissionSources): ReadonlySet<Permission> {
  const granted = new Set<Permission>(GLOBAL_ROLE_PERMISSIONS[sources.globalRole]);

  if (sources.companyRole !== undefined) {
    for (const permission of COMPANY_ROLE_PERMISSIONS[sources.companyRole]) {
      granted.add(permission);
    }
  }

  // Applies only when a company is actually in scope, so a SUPER_ADMIN making a
  // context-free request does not appear to hold company permissions.
  if (sources.hasCompanyContext && sources.globalRole === GlobalRole.SUPER_ADMIN) {
    for (const permission of SUPER_ADMIN_COMPANY_PERMISSIONS) {
      granted.add(permission);
    }
  }

  return granted;
}

export function hasAllPermissions(
  granted: ReadonlySet<Permission>,
  required: readonly Permission[],
): boolean {
  return required.every((permission) => granted.has(permission));
}
