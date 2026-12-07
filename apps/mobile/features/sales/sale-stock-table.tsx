import { View } from 'react-native';

import { Card, Text } from '@/components/ui';
import { groupOrderLines } from '@/features/purchasing/order-lines-table';
import { cn } from '@/lib/cn';
import { formatCount, plural } from '@/lib/format';

import { saleItemRow, type SaleItemRow } from './sale-items-table';
import type { SaleItem } from './types';

/** What a variant holds at a location: a count, or why there is none to show. */
export type Shelf = number | 'checking' | 'unknown';

/** A column of counts beside the quantities: the shelf being drawn from, or the stock now. */
export interface StockColumn {
  /** The column's heading: "Shop". */
  heading: string;
  /** A count as a screen reader says it: "8 at Shop". */
  spoken: (count: number) => string;
  /** By variant id. A line with none shows a dash. */
  counts: ReadonlyMap<string, Shelf>;
  /** Marks a line the count cannot cover: a fulfilment's shelf check. */
  flagShort?: boolean;
}

export interface SaleStockTableProps {
  items: readonly SaleItem[];
  /** Goods leaving (a fulfilment) or coming back (a return). */
  direction: 'out' | 'in';
  /** Signs each quantity with the way it moves, for the review and the receipt. */
  signed?: boolean;
  column?: StockColumn;
}

// Column widths, shared by the heading and every row so the columns line up.
const QTY_CELL = 'w-[48px] text-center';
const COUNT_CELL = 'w-[64px] text-right';

/** How far a line's count falls short of its quantity, or 0. */
export function shortfall(quantity: number, shelf: Shelf | undefined): number {
  return typeof shelf === 'number' ? Math.max(0, quantity - shelf) : 0;
}

/**
 * The lines a fulfilment or a return moves, as a table: one compact row per
 * size under its article, the same order as the sale. Nothing here is typed:
 * the whole sale moves.
 *
 * Beside each quantity, a fulfilment shows what the chosen location holds, in
 * red with what is missing when it is not enough, and the receipt shows the
 * stock left. Both are advisory: the server re-checks the shelf as it moves.
 */
export function SaleStockTable({ items, direction, signed = false, column }: SaleStockTableProps) {
  const groups = groupOrderLines(items.map(saleItemRow));

  return (
    <Card padding="none">
      <View
        className="flex-row items-center gap-2 px-3 py-2"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Text variant="caption" tone="subtle" className="flex-1">
          Size · Colour
        </Text>
        <Text variant="caption" tone="subtle" className={QTY_CELL}>
          Qty
        </Text>
        {column === undefined ? null : (
          <Text variant="caption" tone="subtle" numberOfLines={1} className={COUNT_CELL}>
            {column.heading}
          </Text>
        )}
      </View>

      {groups.map((group) => {
        const pieces = group.lines.reduce((total, row) => total + row.item.quantity, 0);

        return (
          <View key={group.key}>
            <View
              accessible
              accessibilityLabel={[
                group.articleName,
                group.articleNo,
                `${formatCount(pieces)} ${plural(pieces, 'piece')}`,
              ]
                .filter((part) => part !== '')
                .join(', ')}
              className="flex-row items-center gap-3 border-t border-border bg-surface-secondary px-3 py-2"
            >
              <View className="flex-1">
                <Text variant="bodySm" weight="semibold" numberOfLines={1}>
                  {group.articleName}
                </Text>
                {group.articleNo === '' ? null : (
                  <Text variant="caption" tone="subtle" numberOfLines={1}>
                    {group.articleNo}
                  </Text>
                )}
              </View>
              <Text variant="caption" tone="muted">
                {formatCount(pieces)} pcs
              </Text>
            </View>

            {group.lines.map((row, index) => (
              <StockRow
                key={row.item.id}
                row={row}
                direction={direction}
                signed={signed}
                column={column}
                divided={index > 0}
              />
            ))}
          </View>
        );
      })}
    </Card>
  );
}

interface StockRowProps {
  row: SaleItemRow;
  direction: 'out' | 'in';
  signed: boolean;
  column: StockColumn | undefined;
  divided: boolean;
}

function StockRow({ row, direction, signed, column, divided }: StockRowProps) {
  const { quantity } = row.item;
  const variantId = row.item.variant?.variantId;
  const shelf =
    column === undefined || variantId === undefined ? undefined : column.counts.get(variantId);
  const short = column?.flagShort === true ? shortfall(quantity, shelf) : 0;

  const spokenShelf =
    column === undefined
      ? ''
      : typeof shelf === 'number'
        ? [column.spoken(shelf), short > 0 ? `${formatCount(short)} short` : '']
            .filter((part) => part !== '')
            .join(', ')
        : shelf === 'checking'
          ? 'checking stock'
          : '';

  return (
    <View
      accessible
      accessibilityLabel={[
        row.label,
        `${formatCount(quantity)} ${plural(quantity, 'piece')}`,
        spokenShelf,
      ]
        .filter((part) => part !== '')
        .join(', ')}
      className={cn(
        'min-h-[40px] flex-row items-center gap-2 px-3 py-2',
        divided && 'border-t border-border',
      )}
    >
      <View className="flex-1">
        <Text variant="bodySm" numberOfLines={2}>
          {row.name}
        </Text>
        {short > 0 ? (
          <Text variant="caption" tone="destructive" weight="medium">
            {formatCount(short)} short
          </Text>
        ) : null}
      </View>

      <Text
        variant="bodySm"
        weight={signed ? 'semibold' : 'regular'}
        tone={signed ? (direction === 'out' ? 'destructive' : 'success') : 'default'}
        className={QTY_CELL}
      >
        {signed ? (direction === 'out' ? '−' : '+') : ''}
        {formatCount(quantity)}
      </Text>

      {column === undefined ? null : (
        <Text
          variant="bodySm"
          weight={short > 0 ? 'semibold' : 'regular'}
          tone={short > 0 ? 'destructive' : typeof shelf === 'number' ? 'muted' : 'subtle'}
          className={COUNT_CELL}
        >
          {typeof shelf === 'number' ? formatCount(shelf) : shelf === 'checking' ? '…' : '—'}
        </Text>
      )}
    </View>
  );
}
