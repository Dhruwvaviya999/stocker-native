import { productLabel } from './movement-display';
import type { StockTransfer, StockTransferLine } from './types';

/** How many line labels a list row shows before "and N more". */
const SUMMARY_LINES = 2;

/** "Nike Air Max · 9 · Black · BIG × 4". */
export function transferLineLabel(line: StockTransferLine): string {
  return `${productLabel(line.product)} × ${String(line.quantity)}`;
}

/**
 * What a list row says the transfer held: the item for a one-line transfer,
 * otherwise the first few and how many more. The detail screen lists them all.
 */
export function transferContentsSummary(transfer: StockTransfer): string {
  if (transfer.lines.length === 1) return productLabel(transfer.lines[0]?.product ?? null);

  const shown = transfer.lines.slice(0, SUMMARY_LINES).map(transferLineLabel).join(', ');
  const rest = transfer.lines.length - SUMMARY_LINES;
  return rest > 0 ? `${shown} and ${String(rest)} more` : shown;
}

/** "1 item" / "5 items". */
export function itemCountLabel(count: number): string {
  return `${String(count)} ${count === 1 ? 'item' : 'items'}`;
}
