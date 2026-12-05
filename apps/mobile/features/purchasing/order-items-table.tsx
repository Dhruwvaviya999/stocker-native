import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { View } from 'react-native';

import { Card, Pressable, Text } from '@/components/ui';
import { formatVariantLabel } from '@/features/catalog/variant-label';
import { cn } from '@/lib/cn';
import { formatCount, formatPaise, plural } from '@/lib/format';
import { useThemeColors } from '@/lib/theme';

import { groupOrderLines, type ArticleLine } from './order-lines-table';
import { variantLabel } from './purchase-status';
import type { PurchaseOrderItem } from './types';

/**
 * `quantity`: what was asked for (a draft, a cancelled order). `receiving`:
 * what was ordered, what has arrived and what is still due.
 */
export type OrderItemsMode = 'quantity' | 'receiving';

/** One saved line, with what grouping and the row need. */
interface ItemRow extends ArticleLine {
  item: PurchaseOrderItem;
  /** "Nike Air Max · 9 · Black · BIG": the row's accessible name. */
  label: string;
  /** What the row shows: "9 · Black · BIG", the SKU when there is neither, or '—'. */
  name: string;
}

function toRow(item: PurchaseOrderItem): ItemRow {
  const { variant } = item;
  if (variant === null) {
    return { item, articleNo: '', articleName: 'Unknown item', label: 'Unknown item', name: '—' };
  }
  const attributes = formatVariantLabel(variant);
  return {
    item,
    articleNo: variant.articleNo,
    articleName: variant.articleName === '' ? variant.sku : variant.articleName,
    size: variant.size,
    color: variant.color,
    sizeType: variant.sizeType,
    label: variantLabel(variant),
    name: attributes === '' ? variant.sku || '—' : attributes,
  };
}

/** Still to arrive. The server's figure, floored: an over-delivery is not "−2 due". */
function pendingOf(item: PurchaseOrderItem): number {
  return Math.max(0, item.remainingQuantity);
}

function sum(rows: readonly ItemRow[], pick: (item: PurchaseOrderItem) => number): number {
  return rows.reduce((total, row) => total + pick(row.item), 0);
}

/** The article's one rate, or null when its sizes were bought at different prices. */
function sharedRate(rows: readonly ItemRow[]): number | null {
  const first = rows[0]?.item.unitPurchasePricePaise;
  if (first === undefined) return null;
  return rows.every((row) => row.item.unitPurchasePricePaise === first) ? first : null;
}

// Column widths, shared by the heading and every row so the columns line up.
const COUNT_CELL = 'w-[40px] text-center';
const AMOUNT_CELL = 'w-[84px] text-right';

export interface OrderItemsTableProps {
  items: readonly PurchaseOrderItem[];
  mode: OrderItemsMode;
  /** Only the lines still to arrive, with what they are worth (`receiving` mode). */
  pendingOnly?: boolean;
}

/**
 * A saved order's lines as a table: one compact row per size, under its
 * article, the way the order was written and the way a carton is checked.
 *
 * An article's heading carries its figures (amount, and pieces or how many
 * have arrived), its rate when every size shares one, and folds its sizes away
 * when tapped, so a long order can be read article by article. A size that has
 * fully arrived shows a check instead of a zero.
 */
export function OrderItemsTable({ items, mode, pendingOnly = false }: OrderItemsTableProps) {
  const colors = useThemeColors();
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());

  const receiving = mode === 'receiving';
  const showPendingOnly = receiving && pendingOnly;
  // A column only when there is something in it.
  const showReturned = receiving && items.some((item) => item.returnedQuantity > 0);

  const allRows = items.map(toRow);
  const shown = showPendingOnly ? allRows.filter((row) => pendingOf(row.item) > 0) : allRows;
  const groups = groupOrderLines(shown);
  // Each article whole, for what does not change with the view (its rate).
  const articles = new Map(groupOrderLines(allRows).map((group) => [group.key, group.lines]));

  const toggle = (key: string): void => {
    setFolded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const dueValue = (rows: readonly ItemRow[]): number =>
    rows.reduce((total, row) => total + pendingOf(row.item) * row.item.unitPurchasePricePaise, 0);

  const totalPieces = sum(shown, showPendingOnly ? pendingOf : (item) => item.orderedQuantity);
  const totalAmount = showPendingOnly ? dueValue(shown) : sum(shown, (item) => item.lineTotalPaise);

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
        {receiving ? (
          <>
            <Text variant="caption" tone="subtle" className={COUNT_CELL}>
              Ord
            </Text>
            <Text variant="caption" tone="subtle" className={COUNT_CELL}>
              Recd
            </Text>
            <Text variant="caption" tone="subtle" className={COUNT_CELL}>
              Pend
            </Text>
            {showReturned ? (
              <Text variant="caption" tone="subtle" className={COUNT_CELL}>
                Ret
              </Text>
            ) : null}
          </>
        ) : (
          <>
            <Text variant="caption" tone="subtle" className={COUNT_CELL}>
              Qty
            </Text>
            <Text variant="caption" tone="subtle" className={AMOUNT_CELL}>
              Amount
            </Text>
          </>
        )}
      </View>

      {groups.map((group) => {
        const rate = sharedRate(articles.get(group.key) ?? group.lines);
        const ordered = sum(group.lines, (item) => item.orderedQuantity);
        const received = sum(group.lines, (item) => item.receivedQuantity);
        const due = sum(group.lines, pendingOf);
        const amount = showPendingOnly
          ? dueValue(group.lines)
          : sum(group.lines, (item) => item.lineTotalPaise);
        const isFolded = folded.has(group.key);

        const progress = showPendingOnly
          ? `${formatCount(due)} due`
          : receiving
            ? `${formatCount(received)}/${formatCount(ordered)} received`
            : `${formatCount(ordered)} pcs`;
        const progressSpoken =
          receiving && !showPendingOnly
            ? `${formatCount(received)} of ${formatCount(ordered)} received`
            : progress;
        const complete = receiving && !showPendingOnly && ordered > 0 && received >= ordered;
        const sub = [group.articleNo, rate === null ? '' : `${formatPaise(rate)} each`]
          .filter((part) => part !== '')
          .join(' · ');

        return (
          <View key={group.key}>
            <Pressable
              onPress={() => toggle(group.key)}
              accessibilityRole="button"
              accessibilityState={{ expanded: !isFolded }}
              accessibilityLabel={[
                group.articleName,
                group.articleNo,
                progressSpoken,
                formatPaise(amount),
              ]
                .filter((part) => part !== '')
                .join(', ')}
              accessibilityHint={isFolded ? 'Shows its sizes' : 'Hides its sizes'}
              className="flex-row items-center gap-3 border-t border-border bg-surface-secondary px-3 py-2"
            >
              <View className="flex-1">
                <Text variant="bodySm" weight="semibold" numberOfLines={1}>
                  {group.articleName}
                </Text>
                {sub === '' ? null : (
                  <Text variant="caption" tone="subtle" numberOfLines={1}>
                    {sub}
                  </Text>
                )}
              </View>
              <View className="items-end">
                <Text variant="bodySm" weight="semibold">
                  {formatPaise(amount)}
                </Text>
                <Text
                  variant="caption"
                  tone={complete ? 'success' : showPendingOnly ? 'warning' : 'muted'}
                >
                  {progress}
                </Text>
              </View>
              <Ionicons
                name={isFolded ? 'chevron-down' : 'chevron-up'}
                size={18}
                color={colors.muted}
              />
            </Pressable>

            {isFolded
              ? null
              : group.lines.map((row, index) => (
                  <ItemRowView
                    key={row.item.id}
                    row={row}
                    receiving={receiving}
                    showReturned={showReturned}
                    // Each size's own rate, only when the heading cannot give one.
                    showRate={rate === null}
                    divided={index > 0}
                    checkColor={colors.success}
                  />
                ))}
          </View>
        );
      })}

      <View
        className="flex-row items-center justify-between gap-3 border-t border-border px-3 py-3"
        accessible
        accessibilityLabel={`${showPendingOnly ? 'Still due' : 'Subtotal'}, ${shown.length} ${plural(shown.length, 'item')}, ${formatCount(totalPieces)} ${plural(totalPieces, 'piece')}, ${formatPaise(totalAmount)}`}
      >
        <View>
          <Text variant="bodySm" weight="semibold">
            {showPendingOnly ? 'Still due' : 'Subtotal'}
          </Text>
          <Text variant="caption" tone="subtle">
            {shown.length} {plural(shown.length, 'item')} · {formatCount(totalPieces)} pcs
          </Text>
        </View>
        <Text variant="body" weight="semibold">
          {formatPaise(totalAmount)}
        </Text>
      </View>
    </Card>
  );
}

interface ItemRowViewProps {
  row: ItemRow;
  receiving: boolean;
  showReturned: boolean;
  showRate: boolean;
  divided: boolean;
  checkColor: string;
}

function ItemRowView({ row, receiving, showReturned, showRate, divided, checkColor }: ItemRowViewProps) {
  const { item } = row;
  const due = pendingOf(item);
  const rate = formatPaise(item.unitPurchasePricePaise);

  const spoken = receiving
    ? [
        row.label,
        `ordered ${formatCount(item.orderedQuantity)}`,
        `received ${formatCount(item.receivedQuantity)}`,
        due > 0 ? `${formatCount(due)} pending` : 'all received',
        item.returnedQuantity > 0 ? `${formatCount(item.returnedQuantity)} returned` : '',
        showRate ? `${rate} each` : '',
      ]
    : [
        row.label,
        `${formatCount(item.orderedQuantity)} ${plural(item.orderedQuantity, 'piece')}`,
        showRate ? `${rate} each` : '',
        formatPaise(item.lineTotalPaise),
      ];

  return (
    <View
      accessible
      accessibilityLabel={spoken.filter((part) => part !== '').join(', ')}
      className={cn(
        'min-h-[40px] flex-row items-center gap-2 px-3 py-2',
        divided && 'border-t border-border',
      )}
    >
      <View className="flex-1">
        <Text variant="bodySm" numberOfLines={2}>
          {row.name}
        </Text>
        {showRate ? (
          <Text variant="caption" tone="subtle">
            {rate} each
          </Text>
        ) : null}
      </View>

      {receiving ? (
        <>
          <Text variant="bodySm" className={COUNT_CELL}>
            {formatCount(item.orderedQuantity)}
          </Text>
          <Text
            variant="bodySm"
            tone={item.receivedQuantity > 0 ? 'success' : 'subtle'}
            className={COUNT_CELL}
          >
            {formatCount(item.receivedQuantity)}
          </Text>
          {due > 0 ? (
            <Text variant="bodySm" weight="semibold" tone="warning" className={COUNT_CELL}>
              {formatCount(due)}
            </Text>
          ) : (
            <View className="w-[40px] items-center">
              <Ionicons name="checkmark" size={18} color={checkColor} />
            </View>
          )}
          {showReturned ? (
            <Text
              variant="bodySm"
              tone={item.returnedQuantity > 0 ? 'destructive' : 'subtle'}
              className={COUNT_CELL}
            >
              {item.returnedQuantity > 0 ? formatCount(item.returnedQuantity) : '—'}
            </Text>
          ) : null}
        </>
      ) : (
        <>
          <Text variant="bodySm" className={COUNT_CELL}>
            {formatCount(item.orderedQuantity)}
          </Text>
          <Text variant="bodySm" weight="medium" className={AMOUNT_CELL}>
            {formatPaise(item.lineTotalPaise)}
          </Text>
        </>
      )}
    </View>
  );
}
