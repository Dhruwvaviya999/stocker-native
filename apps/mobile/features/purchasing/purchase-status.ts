/**
 * How a purchase order's status is presented, and which actions it permits.
 *
 * Pure functions with no React in them, mirroring the server's state machine.
 * THE SERVER IS AUTHORITATIVE — everything here decides what to OFFER, never
 * what is allowed, and every action is re-checked on the server. Showing an
 * action that always fails is its own kind of broken, which is what this
 * prevents.
 */

import type { BadgeTone } from '@/components/ui';
import { formatVariantLabel, type SizeType } from '@/features/catalog/variant-label';
import type { IoniconName } from '@/components/ui';

import type { PurchaseOrderStatus } from './types';

export const PURCHASE_STATUS_LABEL: Readonly<Record<PurchaseOrderStatus, string>> = {
  DRAFT: 'Draft',
  PENDING: 'Pending',
  PARTIAL: 'Partial',
  RECEIVED: 'Received',
  CANCELLED: 'Cancelled',
};

/**
 * Semantic tones from the existing palette. No new colours.
 *
 * The progression reads as one: neutral while it is only a draft, info once
 * it is a live commitment (not primary: the brand accent is red, and a placed
 * order is not an alarm), warning while it is half-arrived and still needs
 * attention, success when it is complete, destructive when it was called off.
 */
export const PURCHASE_STATUS_TONE: Readonly<Record<PurchaseOrderStatus, BadgeTone>> = {
  DRAFT: 'neutral',
  PENDING: 'info',
  PARTIAL: 'warning',
  RECEIVED: 'success',
  CANCELLED: 'destructive',
};

export const PURCHASE_STATUS_ICON = {
  DRAFT: 'create-outline',
  PENDING: 'paper-plane-outline',
  PARTIAL: 'hourglass-outline',
  RECEIVED: 'checkmark-circle-outline',
  CANCELLED: 'close-circle-outline',
} as const satisfies Record<PurchaseOrderStatus, IoniconName>;

/** Every status, in the order the list screen's filter chips show them. */
export const PURCHASE_STATUSES: readonly PurchaseOrderStatus[] = [
  'DRAFT',
  'PENDING',
  'PARTIAL',
  'RECEIVED',
  'CANCELLED',
];

/** The only editable state. Mirrors `EDITABLE_STATUSES` on the server. */
export function canEdit(status: PurchaseOrderStatus): boolean {
  return status === 'DRAFT';
}

export function canSubmit(status: PurchaseOrderStatus): boolean {
  return status === 'DRAFT';
}

/**
 * Cancellable from DRAFT and PENDING only.
 *
 * NOT from PARTIAL: some of those goods are on a shelf and their
 * movements are already in the ledger, so marking the order cancelled would
 * claim they never arrived.
 */
export function canCancel(status: PurchaseOrderStatus): boolean {
  return status === 'DRAFT' || status === 'PENDING';
}

/** Goods may arrive against a live order, never a draft or a closed one. */
export function canReceive(status: PurchaseOrderStatus): boolean {
  return status === 'PENDING' || status === 'PARTIAL';
}

/**
 * Whether goods can be sent back to the supplier: the order has received stock
 * (PARTIAL or RECEIVED) and at least one line still has units not yet returned.
 * The status alone is not enough — a line whose deliveries were all returned has
 * nothing left to give back. The server re-checks both.
 */
export function canReturnToSupplier(order: {
  status: PurchaseOrderStatus;
  items: readonly { returnableQuantity: number }[];
}): boolean {
  return hasArrivals(order.status) && order.items.some((item) => item.returnableQuantity > 0);
}

/** True once anything has arrived — used to decide whether to show history. */
export function hasArrivals(status: PurchaseOrderStatus): boolean {
  return status === 'PARTIAL' || status === 'RECEIVED';
}

/**
 * A short absolute date, for order and expected dates.
 *
 * Absolute rather than relative: these are commercial dates somebody reconciles
 * against paperwork, and "in 3 days" is not what is printed on the order.
 */
export { formatDate, formatDateTime } from '@/lib/format';

/**
 * "Nike Air Max 90 · 9 · Black · BIG", or the SKU when the product is gone.
 *
 * Never empty: an order line whose variant can no longer be loaded is still a
 * real commercial fact, and dropping it because its label is missing would put a
 * hole in the order.
 */
export function variantLabel(variant: { articleName: string; sku: string; size?: string; color?: string; sizeType?: SizeType } | null): string {
  if (variant === null) return 'Unknown item';

  const attributes = formatVariantLabel(variant);
  const suffix = attributes === '' ? '' : ` · ${attributes}`;
  const name = variant.articleName === '' ? variant.sku : variant.articleName;

  return `${name}${suffix}`;
}

/** The secondary line: article number and SKU, whichever exist. */
export function variantSubLabel(variant: { articleNo: string; sku: string } | null): string {
  if (variant === null) return '';
  return [variant.articleNo, variant.sku].filter((part) => part !== '').join(' · ');
}

/** "60 of 100 received" — the one-line progress summary a card shows. */
export function receivedSummary(received: number, ordered: number): string {
  return `${String(received)} of ${String(ordered)} received`;
}

/** 0–1, for a progress bar. Guards against a zero-quantity order. */
export function receivedFraction(received: number, ordered: number): number {
  if (ordered <= 0) return 0;
  return Math.min(1, Math.max(0, received / ordered));
}
