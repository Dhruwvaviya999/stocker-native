import { Badge, type BadgeSize, type BadgeTone } from '@/components/ui';
import type { IoniconName } from '@/components/ui';

import { PERSISTED_STOCK_STATE_LABEL, type PersistedStockState } from './types';

/**
 * One position's stock state, as a pill.
 *
 * ============ THE STATE IS READ, NEVER COMPUTED ============
 * Every screen that shows "Low stock" gets the words from here, and this
 * component gets them from `position.stockState` — the value the SERVER wrote
 * inside the same atomic update that changed the quantity, and the value its
 * alerting decided from.
 *
 * A `quantity <= reorderPoint` in a component would be a third implementation
 * of that rule, free to disagree with the two that already exist. When it did
 * disagree, the screen would say "Low stock" while no notification had been
 * sent — or the reverse — and there would be no way to tell which was right.
 * ==========================================================
 */

const TONE: Readonly<Record<PersistedStockState, BadgeTone>> = {
  // Deliberately NOT badged in the normal case; see `showNormal` below.
  NORMAL: 'success',
  // Warning, not destructive: low stock is a thing to act on today, not a
  // failure. Reserving destructive for empty keeps the distinction visible at a
  // glance in a long list.
  LOW: 'warning',
  OUT_OF_STOCK: 'destructive',
};

const ICON: Readonly<Record<PersistedStockState, IoniconName>> = {
  NORMAL: 'checkmark-circle-outline',
  LOW: 'alert-circle-outline',
  OUT_OF_STOCK: 'close-circle-outline',
};

export function stockStateTone(state: PersistedStockState): BadgeTone {
  return TONE[state];
}

export interface StockStateBadgeProps {
  state: PersistedStockState;
  /**
   * Whether to render anything at all for a healthy position.
   *
   * Defaults to FALSE. In a list, a badge on every row that is fine is noise
   * that makes the rows that are not fine harder to find — the absence of a
   * badge is the clearest possible "nothing to see here". A detail screen sets
   * this true, because there the state is the answer to a question somebody
   * asked by opening the screen.
   */
  showNormal?: boolean;
  /** Muted positions are labelled as such, rather than silently looking normal. */
  muted?: boolean;
  size?: BadgeSize;
  className?: string;
}

export function StockStateBadge({
  state,
  showNormal = false,
  muted = false,
  size = 'sm',
  className,
}: StockStateBadgeProps) {
  if (state === 'NORMAL' && !showNormal) return null;

  // A muted position still shows its real state, greyed: the state is true, and
  // only the alerting is switched off. Hiding it would make "we stopped warning
  // you" look like "there is nothing to warn you about".
  const label = muted
    ? `${PERSISTED_STOCK_STATE_LABEL[state]} · alerts off`
    : PERSISTED_STOCK_STATE_LABEL[state];

  return (
    <Badge
      label={label}
      tone={muted ? 'neutral' : TONE[state]}
      icon={muted ? 'notifications-off-outline' : ICON[state]}
      size={size}
      className={className}
    />
  );
}
