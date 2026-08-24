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
import type { IoniconName } from '@/components/ui';

import type { PurchaseOrderStatus } from './types';

export const PURCHASE_STATUS_LABEL: Readonly<Record<PurchaseOrderStatus, string>> = {
  DRAFT: 'Draft',
  ORDERED: 'Ordered',
  PARTIALLY_RECEIVED: 'Partially received',
  RECEIVED: 'Received',
  CANCELLED: 'Cancelled',
};

/**
 * Semantic tones from the existing palette. No new colours.
 *
 * The progression reads as one: neutral while it is only a draft, primary once
 * it is a live commitment, warning while it is half-arrived and still needs
 * attention, success when it is complete, destructive when it was called off.
 */
export const PURCHASE_STATUS_TONE: Readonly<Record<PurchaseOrderStatus, BadgeTone>> = {
  DRAFT: 'neutral',
  ORDERED: 'primary',
  PARTIALLY_RECEIVED: 'warning',
  RECEIVED: 'success',
  CANCELLED: 'destructive',
};

export const PURCHASE_STATUS_ICON = {
  DRAFT: 'create-outline',
  ORDERED: 'paper-plane-outline',
  PARTIALLY_RECEIVED: 'hourglass-outline',
  RECEIVED: 'checkmark-circle-outline',
  CANCELLED: 'close-circle-outline',
} as const satisfies Record<PurchaseOrderStatus, IoniconName>;

/** Every status, in the order the list screen's filter chips show them. */
export const PURCHASE_STATUSES: readonly PurchaseOrderStatus[] = [
  'DRAFT',
  'ORDERED',
  'PARTIALLY_RECEIVED',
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
 * Cancellable from DRAFT and ORDERED only.
 *
 * NOT from PARTIALLY_RECEIVED: some of those goods are on a shelf and their
 * movements are already in the ledger, so marking the order cancelled would
 * claim they never arrived.
 */
export function canCancel(status: PurchaseOrderStatus): boolean {
  return status === 'DRAFT' || status === 'ORDERED';
}

/** Goods may arrive against a live order, never a draft or a closed one. */
export function canReceive(status: PurchaseOrderStatus): boolean {
  return status === 'ORDERED' || status === 'PARTIALLY_RECEIVED';
}

/** True once anything has arrived — used to decide whether to show history. */
export function hasArrivals(status: PurchaseOrderStatus): boolean {
  return status === 'PARTIALLY_RECEIVED' || status === 'RECEIVED';
}

/**
 * A short absolute date, for order and expected dates.
 *
 * Absolute rather than relative: these are commercial dates somebody reconciles
 * against paperwork, and "in 3 days" is not what is printed on the order.
 */
export function formatDate(iso: string | undefined): string {
  if (iso === undefined || iso === '') return '';

  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;

  return date.toLocaleDateString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

/** Date and time, for the receiving history where the hour matters. */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;

  return date.toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * "Nike Air Max 90 · 9 / Black", or the SKU when the product is gone.
 *
 * Never empty: an order line whose variant can no longer be loaded is still a
 * real commercial fact, and dropping it because its label is missing would put a
 * hole in the order.
 */
export function variantLabel(variant: { articleName: string; sku: string; size?: string; color?: string } | null): string {
  if (variant === null) return 'Unknown item';

  const attributes = [variant.size, variant.color].filter(
    (part): part is string => part !== undefined && part !== '',
  );
  const suffix = attributes.length === 0 ? '' : ` · ${attributes.join(' / ')}`;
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
