/**
 * What distinguishes the five stock operations, in one table.
 *
 * The form that renders them is deliberately shared: they ask nearly the same
 * questions, and five near-identical screens is five places for the confirmation
 * summary to drift apart. What actually differs — the verb, the direction, the
 * colour, whether a reason is required — is data, and lives here.
 */

import type { ButtonProps, IoniconName } from '@/components/ui';

import type { InventoryLocation } from './types';

/** The route parameter that selects an operation. Also the idempotency prefix. */
export const OPERATION_KINDS = [
  'stock-in',
  'stock-out',
  'transfer',
  'adjustment',
  'return',
] as const;

export type OperationKind = (typeof OPERATION_KINDS)[number];

export function isOperationKind(value: string): value is OperationKind {
  return (OPERATION_KINDS as readonly string[]).includes(value);
}

/** How the operation moves the position it names. */
export type OperationDirection = 'increase' | 'decrease' | 'set' | 'move';

export interface OperationConfig {
  kind: OperationKind;
  title: string;
  /** Imperative, on the confirm button. "Add stock", not "Stock added". */
  action: string;
  icon: IoniconName;
  direction: OperationDirection;
  /**
   * Confirm-button variant. `primary`, the app's action colour, for the
   * operations that add, move or return stock; `destructive` for the one that
   * removes it; `secondary` for the adjustment, which overwrites a recorded
   * figure with a human's word.
   */
  tone: NonNullable<ButtonProps['variant']>;
  /** Which permission the server will check. Shown in the "not allowed" copy. */
  permission: string;
  /** True only for adjustment — see `StockAdjustmentDto` on the server. */
  reasonRequired: boolean;
  /** Label above the quantity field. */
  quantityLabel: string;
  quantityHint: string;
  /** Sentence under the title explaining what this does to stock. */
  description: string;
}

export const OPERATION_CONFIG: Readonly<Record<OperationKind, OperationConfig>> = {
  'stock-in': {
    kind: 'stock-in',
    title: 'Stock in',
    action: 'Add stock',
    icon: 'arrow-down-circle',
    direction: 'increase',
    tone: 'primary',
    permission: 'inventory:stock_in',
    reasonRequired: false,
    quantityLabel: 'Quantity received',
    quantityHint: 'How many units arrived',
    description: 'Books goods in and records a purchase movement.',
  },
  'stock-out': {
    kind: 'stock-out',
    title: 'Stock out',
    action: 'Remove stock',
    icon: 'arrow-up-circle',
    direction: 'decrease',
    tone: 'destructive',
    permission: 'inventory:stock_out',
    reasonRequired: false,
    quantityLabel: 'Quantity issued',
    quantityHint: 'How many units left this location',
    description: 'Takes goods out and records a sale movement.',
  },
  transfer: {
    kind: 'transfer',
    title: 'Transfer',
    action: 'Transfer stock',
    icon: 'swap-horizontal',
    direction: 'move',
    tone: 'primary',
    permission: 'inventory:transfer',
    reasonRequired: false,
    quantityLabel: 'Quantity to move',
    quantityHint: 'Both locations change together, or neither does',
    description: 'Moves stock between locations. The total on hand does not change.',
  },
  adjustment: {
    kind: 'adjustment',
    title: 'Adjustment',
    action: 'Save count',
    icon: 'construct',
    direction: 'set',
    tone: 'secondary',
    permission: 'inventory:adjust',
    // The one operation that requires it: every other type explains itself, while
    // an adjustment overwrites the recorded quantity with a person's word.
    reasonRequired: true,
    quantityLabel: 'Counted quantity',
    quantityHint: 'What is actually on the shelf right now',
    description: 'Corrects the recorded quantity to match a physical count.',
  },
  return: {
    kind: 'return',
    // Recorded as a SALES_RETURN movement: goods a customer brought back.
    title: 'Customer return',
    action: 'Record customer return',
    icon: 'return-down-back',
    direction: 'increase',
    tone: 'primary',
    permission: 'inventory:return',
    reasonRequired: false,
    quantityLabel: 'Quantity returned',
    quantityHint: 'How many units came back',
    description: 'Puts goods a customer brought back into stock.',
  },
};

/**
 * The resulting quantity, for the confirmation summary.
 *
 * A PREDICTION, and labelled as one on screen. The server recomputes it inside
 * the transaction from whatever it finds, so a concurrent sale can legitimately
 * make the real answer different — which is exactly why the screen shows the
 * server's number afterwards rather than this one.
 */
export function predictQuantity(
  direction: OperationDirection,
  current: number,
  entered: number,
): number {
  switch (direction) {
    case 'increase':
      return current + entered;
    case 'decrease':
      return current - entered;
    case 'set':
      return entered;
    case 'move':
      return current - entered;
  }
}

/** `'stock-in'` -> the label a person reads. Used in confirmations and toasts. */
export function operationTitle(kind: OperationKind): string {
  return OPERATION_CONFIG[kind].title;
}

/** Locations the operation may target, given what the variant currently holds. */
export function locationsWithStock(
  positions: readonly { location: InventoryLocation; quantity: number }[],
): InventoryLocation[] {
  return positions.filter((position) => position.quantity > 0).map((position) => position.location);
}
