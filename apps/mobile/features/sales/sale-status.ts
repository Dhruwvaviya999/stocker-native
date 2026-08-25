/**
 * How a sale's status is presented, and which actions it permits.
 *
 * Pure functions with no React in them, mirroring the server's state machine.
 * THE SERVER IS AUTHORITATIVE — everything here decides what to OFFER, never
 * what is allowed, and every action is re-checked on the server. Showing an
 * action that always fails is its own kind of broken, which is what this
 * prevents.
 */

import type { BadgeTone, IoniconName } from '@/components/ui';

import type { SaleStatus } from './types';

export const SALE_STATUS_LABEL: Readonly<Record<SaleStatus, string>> = {
  DRAFT: 'Draft',
  CONFIRMED: 'Confirmed',
  FULFILLED: 'Fulfilled',
  CANCELLED: 'Cancelled',
  RETURNED: 'Returned',
};

/**
 * Semantic tones from the existing palette. No new colours.
 *
 * The progression reads as one: neutral while it is only a draft, primary once
 * it is a live commitment, success when the goods have gone, destructive when it
 * was called off, warning when goods came back — a returned sale is not a
 * failure, but it is something somebody should notice.
 */
export const SALE_STATUS_TONE: Readonly<Record<SaleStatus, BadgeTone>> = {
  DRAFT: 'neutral',
  CONFIRMED: 'primary',
  FULFILLED: 'success',
  CANCELLED: 'destructive',
  RETURNED: 'warning',
};

export const SALE_STATUS_ICON = {
  DRAFT: 'create-outline',
  CONFIRMED: 'checkmark-circle-outline',
  FULFILLED: 'bag-check-outline',
  CANCELLED: 'close-circle-outline',
  RETURNED: 'return-down-back-outline',
} as const satisfies Record<SaleStatus, IoniconName>;

/** Every status, in the order the list screen's filter chips show them. */
export const SALE_STATUSES: readonly SaleStatus[] = [
  'DRAFT',
  'CONFIRMED',
  'FULFILLED',
  'CANCELLED',
  'RETURNED',
];

/** The only editable state. Mirrors `EDITABLE_STATUSES` on the server. */
export function canEdit(status: SaleStatus): boolean {
  return status === 'DRAFT';
}

export function canConfirm(status: SaleStatus): boolean {
  return status === 'DRAFT';
}

/**
 * Cancellable from DRAFT and CONFIRMED only.
 *
 * NOT from FULFILLED: those goods have gone and their SALE movement is in the
 * ledger, so cancelling would claim they never left. Taking them back is a
 * return.
 */
export function canCancel(status: SaleStatus): boolean {
  return status === 'DRAFT' || status === 'CONFIRMED';
}

/** Goods leave only against an agreed sale. */
export function canFulfil(status: SaleStatus): boolean {
  return status === 'CONFIRMED';
}

/** Goods can only come back if they went out. */
export function canReturn(status: SaleStatus): boolean {
  return status === 'FULFILLED';
}

/** Terminal states — nothing further can happen. */
export function isTerminal(status: SaleStatus): boolean {
  return status === 'CANCELLED' || status === 'RETURNED';
}

/**
 * A short absolute date.
 *
 * Absolute rather than relative: these are commercial dates somebody reconciles
 * against paperwork, and "3 days ago" is not what is printed on a receipt.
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

/** Date and time, for fulfilment and return records where the hour matters. */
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

/** The customer's name, or the walk-in label. Never empty. */
export function customerLabel(customer: { name: string } | null): string {
  return customer === null ? 'Walk-in customer' : customer.name;
}

/**
 * "Nike Air Max 90 · 9 / Black", or the SKU when the product is gone.
 *
 * Never empty: a sold line whose variant can no longer be loaded is still a real
 * commercial fact, and dropping it because its label is missing would put a hole
 * in the sale.
 */
export function variantLabel(
  variant: { articleName: string; sku: string; size?: string; color?: string } | null,
): string {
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
