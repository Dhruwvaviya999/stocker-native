import type { IoniconName } from '@/components/ui';

import { AUDIT_ACTION_LABEL, type AuditAction, type AuditActor, type AuditLog } from './types';

/**
 * How an audit event reads on screen.
 *
 * Kept out of the components so the wording and the iconography are decided in
 * one place, and so the grouping and row tests can assert them without
 * rendering anything.
 */

/**
 * What KIND of change an action is, for colour.
 *
 * Three tones, and the split is by CONSEQUENCE rather than by domain — somebody
 * scanning a feed is asking "did anything worrying happen", and a category
 * being renamed and a member being removed should not look the same.
 *
 *   destructive  something was removed, cancelled, revoked or overwritten
 *   warning      something was corrected or reconfigured — true but worth a look
 *   default      routine creation and progress
 *
 * Deliberately NOT "success" for the routine case. An audit trail is not a list
 * of good news, and a wall of green ticks would make the two rows that matter
 * harder to find — the same argument the stock-state badge makes for saying
 * nothing about a healthy position.
 */
export type AuditTone = 'default' | 'warning' | 'destructive';

const DESTRUCTIVE_ACTIONS: ReadonlySet<AuditAction> = new Set<AuditAction>([
  'MEMBER_REMOVED',
  'MEMBER_DEACTIVATED',
  'CATEGORY_DEACTIVATED',
  'BRAND_DEACTIVATED',
  'PRODUCT_DEACTIVATED',
  'VARIANT_DEACTIVATED',
  'SUPPLIER_DEACTIVATED',
  'CUSTOMER_DEACTIVATED',
  'PURCHASE_CANCELLED',
  'SALE_CANCELLED',
  'SALE_RETURNED',
]);

const WARNING_ACTIONS: ReadonlySet<AuditAction> = new Set<AuditAction>([
  'MEMBER_ROLE_CHANGED',
  'INVENTORY_ADJUSTMENT',
  'INVENTORY_REORDER_SETTINGS_UPDATED',
  'INVENTORY_TRANSFER',
]);

export function auditTone(action: AuditAction): AuditTone {
  if (DESTRUCTIVE_ACTIONS.has(action)) return 'destructive';
  if (WARNING_ACTIONS.has(action)) return 'warning';
  return 'default';
}

/**
 * An icon per action FAMILY, not per action.
 *
 * Forty-five distinct glyphs would be decoration rather than information — the
 * icon's job is to let somebody skim a feed and see "that block is stock, that
 * block is people", and the summary line says what actually happened.
 */
export function auditIcon(action: AuditAction): IoniconName {
  if (action.startsWith('MEMBER_') || action.startsWith('COMPANY_')) return 'people-outline';
  if (action.startsWith('INVENTORY_')) return 'cube-outline';
  if (action.startsWith('SALE_')) return 'cart-outline';
  if (action.startsWith('PURCHASE_') || action.startsWith('SUPPLIER_')) return 'receipt-outline';
  if (action.startsWith('CUSTOMER_')) return 'person-outline';
  return 'pricetags-outline';
}

export function auditActionLabel(action: AuditAction): string {
  return AUDIT_ACTION_LABEL[action];
}

/**
 * Who to attribute an event to, as a line of text.
 *
 * A system event says "System" rather than leaving a blank, because a blank
 * reads as missing data. The two are genuinely different facts and the trail
 * should not make one look like the other.
 */
export function auditActorLabel(actor: AuditActor): string {
  if (actor.type === 'SYSTEM') return 'System';
  return actor.name ?? 'Unknown';
}

/** "MANAGER" or nothing. The role held AT THE TIME, from the record. */
export function auditActorRoleLabel(actor: AuditActor): string | null {
  return actor.role;
}

/**
 * The time of day, in the DEVICE's timezone.
 *
 * The date itself is carried by the section header — see `groupAuditLogs` — so
 * a row shows only the clock, which is what somebody reading "Today" wants.
 * The API stays UTC throughout; the conversion happens here, at the edge.
 */
export function formatAuditTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;

  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/** The full instant, for the detail screen where there is no section header. */
export function formatAuditTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;

  return date.toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/* -------------------------------------------------------------------------- */
/* Metadata                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The metadata keys this app knows how to label, and what to call them.
 *
 * ============ WHY AN ALLOW-LIST AND NOT A LOOP ============
 * Section 45: only display metadata that was intentionally stored, and do not
 * render arbitrary object trees. Walking whatever the server sent would put
 * raw keys like `previousReorderPoint` on screen in a monospace blob, and would
 * quietly start displaying any field a later phase adds — including one added
 * without anybody thinking about who reads this screen.
 *
 * So a key appears here or it does not appear at all. An unknown key is not an
 * error and is not shown; the summary already says what happened.
 * ==========================================================
 */
const METADATA_LABEL: Readonly<Record<string, string>> = {
  quantity: 'Quantity',
  quantityBefore: 'Before',
  quantityAfter: 'After',
  delta: 'Change',
  location: 'Location',
  fromLocation: 'From',
  toLocation: 'To',
  sku: 'SKU',
  reason: 'Reason',

  changed: 'Fields changed',
  name: 'Name',
  previousName: 'Previous name',
  newName: 'New name',
  articleNo: 'Article no.',
  variantCount: 'Variants',

  role: 'Role',
  previousRole: 'Previous role',
  newRole: 'New role',

  reorderPoint: 'Reorder point',
  previousReorderPoint: 'Previous reorder point',
  reorderTarget: 'Reorder target',
  previousReorderTarget: 'Previous reorder target',
  alertsEnabled: 'Alerts',
  previousAlertsEnabled: 'Alerts were',

  purchaseOrderNumber: 'Purchase order',
  salesOrderNumber: 'Sale',
  itemCount: 'Lines',
  lineCount: 'Lines',
  unitCount: 'Units',
  totalQuantity: 'Units',
  orderStatus: 'Order status',
  previousStatus: 'Previous status',
  subtotalPaise: 'Subtotal',
};

/**
 * Keys that identify a record rather than describe the event.
 *
 * Not shown as detail rows: `customerId` next to "Sale fulfilled" is a
 * twenty-four character string that tells a reader nothing. They stay in the
 * payload for anybody querying the API directly.
 */
const IDENTIFIER_KEYS: ReadonlySet<string> = new Set([
  'userId',
  'customerId',
  'supplierId',
  'variantId',
  'productId',
  'membershipId',
  'receiptId',
]);

export interface AuditDetailRow {
  key: string;
  label: string;
  value: string;
}

function formatValue(key: string, value: unknown): string | null {
  if (value === null || value === undefined) return null;

  if (Array.isArray(value)) {
    const parts = value.filter((entry) => typeof entry === 'string' || typeof entry === 'number');
    return parts.length === 0 ? null : parts.join(', ');
  }

  if (typeof value === 'boolean') {
    // `alertsEnabled: false` reads as "Alerts: Off", which is what somebody
    // asking "who silenced the alerts" needs to see.
    return value ? 'On' : 'Off';
  }

  if (typeof value === 'number') {
    // Money is stored in paise everywhere in this application. Rendering the
    // integer would be off by a factor of a hundred, which is worse than not
    // rendering it, so it is converted here rather than shown raw.
    if (key.endsWith('Paise')) return `₹${(value / 100).toFixed(2)}`;
    // A signed change is the whole meaning of an adjustment.
    if (key === 'delta' && value > 0) return `+${String(value)}`;
    return String(value);
  }

  if (typeof value === 'string') return value;

  // Anything else — an object that somehow survived the server's sanitiser — is
  // not rendered. Section 45.
  return null;
}

/**
 * The metadata rows a detail screen should show, in a stable order.
 *
 * Ordered by the allow-list rather than by whatever order the object arrived
 * in, so the same event always reads the same way.
 */
export function auditDetailRows(log: AuditLog): AuditDetailRow[] {
  const metadata = log.metadata;
  if (metadata === null) return [];

  const rows: AuditDetailRow[] = [];

  for (const [key, label] of Object.entries(METADATA_LABEL)) {
    if (IDENTIFIER_KEYS.has(key)) continue;
    if (!(key in metadata)) continue;

    const value = formatValue(key, metadata[key]);
    if (value === null) continue;

    rows.push({ key, label, value });
  }

  return rows;
}
