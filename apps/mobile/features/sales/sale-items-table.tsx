import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { View } from 'react-native';

import { Card, Pressable, Text } from '@/components/ui';
import { formatVariantLabel } from '@/features/catalog/variant-label';
import { groupOrderLines, type ArticleLine } from '@/features/purchasing/order-lines-table';
import { cn } from '@/lib/cn';
import { formatCount, formatPaise, plural } from '@/lib/format';
import { useThemeColors } from '@/lib/theme';

import { variantLabel } from './sale-status';
import type { SaleItem } from './types';

/** One sold line, with what grouping and the row need. */
export interface SaleItemRow extends ArticleLine {
  item: SaleItem;
  /** "Nike Air Max · 9 · Black · BIG": the row's accessible name. */
  label: string;
  /** What the row shows: "9 · Black · BIG", the SKU when there is neither, or '—'. */
  name: string;
}

export function saleItemRow(item: SaleItem): SaleItemRow {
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

function sum(rows: readonly SaleItemRow[], pick: (item: SaleItem) => number): number {
  return rows.reduce((total, row) => total + pick(row.item), 0);
}

/** The article's one rate, or null when its sizes were sold at different prices. */
function sharedRate(rows: readonly SaleItemRow[]): number | null {
  const first = rows[0]?.item.unitSellingPricePaise;
  if (first === undefined) return null;
  return rows.every((row) => row.item.unitSellingPricePaise === first) ? first : null;
}

// Column widths, shared by the heading and every row so the columns line up.
const COUNT_CELL = 'w-[40px] text-center';
const AMOUNT_CELL = 'w-[84px] text-right';

export interface SaleItemsTableProps {
  items: readonly SaleItem[];
}

/**
 * A saved sale's lines as a table: one compact row per size, under its
 * article, the same way the sale was drafted.
 *
 * An article's heading carries its amount and pieces, and its rate when every
 * size was sold at one; it folds its sizes away when tapped, so a long sale
 * can be read article by article. A size sold at a different rate from the
 * rest of its article shows its own.
 */
export function SaleItemsTable({ items }: SaleItemsTableProps) {
  const colors = useThemeColors();
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());

  const rows = items.map(saleItemRow);
  const groups = groupOrderLines(rows);

  const toggle = (key: string): void => {
    setFolded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const totalPieces = sum(rows, (item) => item.quantity);
  const totalAmount = sum(rows, (item) => item.lineTotalPaise);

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
        <Text variant="caption" tone="subtle" className={COUNT_CELL}>
          Qty
        </Text>
        <Text variant="caption" tone="subtle" className={AMOUNT_CELL}>
          Amount
        </Text>
      </View>

      {groups.map((group) => {
        const rate = sharedRate(group.lines);
        const pieces = sum(group.lines, (item) => item.quantity);
        const amount = sum(group.lines, (item) => item.lineTotalPaise);
        const isFolded = folded.has(group.key);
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
                `${formatCount(pieces)} ${plural(pieces, 'piece')}`,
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
                <Text variant="caption" tone="muted">
                  {formatCount(pieces)} pcs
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
                    // Each size's own rate, only when the heading cannot give one.
                    showRate={rate === null}
                    divided={index > 0}
                  />
                ))}
          </View>
        );
      })}

      <View
        className="flex-row items-center justify-between gap-3 border-t border-border px-3 py-3"
        accessible
        accessibilityLabel={`Subtotal, ${rows.length} ${plural(rows.length, 'item')}, ${formatCount(totalPieces)} ${plural(totalPieces, 'piece')}, ${formatPaise(totalAmount)}`}
      >
        <View>
          <Text variant="bodySm" weight="semibold">
            Subtotal
          </Text>
          <Text variant="caption" tone="subtle">
            {rows.length} {plural(rows.length, 'item')} · {formatCount(totalPieces)} pcs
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
  row: SaleItemRow;
  showRate: boolean;
  divided: boolean;
}

function ItemRowView({ row, showRate, divided }: ItemRowViewProps) {
  const { item } = row;
  const rate = formatPaise(item.unitSellingPricePaise);

  return (
    <View
      accessible
      accessibilityLabel={[
        row.label,
        `${formatCount(item.quantity)} ${plural(item.quantity, 'piece')}`,
        showRate ? `${rate} each` : '',
        formatPaise(item.lineTotalPaise),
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
        {showRate ? (
          <Text variant="caption" tone="subtle">
            {rate} each
          </Text>
        ) : null}
      </View>
      <Text variant="bodySm" className={COUNT_CELL}>
        {formatCount(item.quantity)}
      </Text>
      <Text variant="bodySm" weight="medium" className={AMOUNT_CELL}>
        {formatPaise(item.lineTotalPaise)}
      </Text>
    </View>
  );
}
