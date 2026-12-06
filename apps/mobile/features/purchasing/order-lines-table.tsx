import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentRef } from 'react';
import { useRef, useState } from 'react';
import { Platform, TextInput as RNTextInput, View } from 'react-native';

import { SheetTextInput } from '@/components/overlay';
import { Card, IconButton, Pressable, Text } from '@/components/ui';
import { typography } from '@/constants/theme';
import type { VariantAttributes } from '@/features/catalog/variant-label';
import { cn } from '@/lib/cn';
import { formatCount, formatPaise, inputToPaise, plural } from '@/lib/format';
import { useThemeColors } from '@/lib/theme';

/** What grouping needs of a line: its article, and the attributes a size run is sorted by. */
export interface ArticleLine extends VariantAttributes {
  articleNo: string;
  articleName: string;
}

/**
 * One line of an order (a purchase order or a sale) as it is being edited.
 * Strings, so a half-typed value is valid.
 */
export interface OrderLine extends ArticleLine {
  variantId: string;
  /** Article and variant together, for accessible names: "Nike Air Max · 9 · Black · BIG". */
  label: string;
  /** "9 · Black · BIG", or '' for a variant with neither size nor colour. */
  variantLabel: string;
  /** Shown in place of `variantLabel` when that is empty. */
  sku: string;
  quantity: string;
  /**
   * Rupees. Set where the line came from (the catalog's price, or the saved
   * document's) and shown, not typed.
   */
  unitPrice: string;
}

export interface OrderLineGroup<T extends ArticleLine = OrderLine> {
  key: string;
  articleName: string;
  articleNo: string;
  lines: T[];
}

/** A whole quantity, or null while the field holds anything else. */
export function parseQuantity(text: string): number | null {
  const trimmed = text.trim();
  return /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : null;
}

const SIZE_TYPE_ORDER = { SMALL: 0, BIG: 1 } as const;

function compareText(a: string | undefined, b: string | undefined): number {
  return (a ?? '').localeCompare(b ?? '', 'en', { numeric: true, sensitivity: 'base' });
}

/** Colour, then size type, then size, so a size run reads 6, 7, 8 and not 10, 6, 7. */
function compareVariants(a: ArticleLine, b: ArticleLine): number {
  return (
    compareText(a.color, b.color) ||
    (a.sizeType === undefined ? 1 : SIZE_TYPE_ORDER[a.sizeType]) -
      (b.sizeType === undefined ? 1 : SIZE_TYPE_ORDER[b.sizeType]) ||
    compareText(a.size, b.size)
  );
}

/**
 * The lines under their article, articles in the order they were first added.
 *
 * A footwear order is an article in a run of sizes, and that is how a supplier's
 * list and a carton are laid out, so it is the order that can be checked
 * against them. It is also the order the lines are SENT in, so the saved order
 * reads the same as the form did, and the order a saved order is SHOWN in.
 */
export function groupOrderLines<T extends ArticleLine>(lines: readonly T[]): OrderLineGroup<T>[] {
  const groups = new Map<string, OrderLineGroup<T>>();
  for (const line of lines) {
    const key = line.articleNo !== '' ? `no:${line.articleNo}` : `name:${line.articleName}`;
    let group = groups.get(key);
    if (group === undefined) {
      group = { key, articleName: line.articleName, articleNo: line.articleNo, lines: [] };
      groups.set(key, group);
    }
    group.lines.push(line);
  }
  for (const group of groups.values()) group.lines.sort(compareVariants);
  return [...groups.values()];
}

function totalsOf(lines: readonly OrderLine[]): { pieces: number; paise: number } {
  return lines.reduce(
    (sum, line) => {
      const quantity = parseQuantity(line.quantity) ?? 0;
      return {
        pieces: sum.pieces + quantity,
        paise: sum.paise + quantity * (inputToPaise(line.unitPrice) ?? 0),
      };
    },
    { pieces: 0, paise: 0 },
  );
}

// Column widths, shared by the heading and every row so the columns line up.
const QTY_CELL = 'w-[56px]';
const RATE_CELL = 'w-[88px]';
/** The remove button's 28px box (`IconButton` size `xs`). */
const REMOVE_CELL = 'w-[28px]';

export interface OrderLinesTableProps {
  lines: readonly OrderLine[];
  /** Outlines invalid cells, once a save has been tried. */
  showErrors: boolean;
  onChange: (variantId: string, patch: Pick<OrderLine, 'quantity'>) => void;
  onRemove: (variantId: string) => void;
  /**
   * Makes each rate a button that calls this, for a document whose rate can be
   * agreed line by line (a sale's discount). Without it the rate is plain text.
   */
  onRatePress?: (variantId: string) => void;
}

/**
 * The order's lines as a table: one compact row per variant, grouped under its
 * article, with the article's pieces and amount on its heading and the order's
 * on the last row.
 *
 * Only the quantity is typed. The rate is shown: it is the catalog's price (or
 * the saved document's), and a field for it on every row was clutter for a
 * figure that is set on the product. Where it can still be changed, it is
 * tapped (`onRatePress`). The keyboard's next key moves DOWN the quantity
 * column, because filling an order is typing the quantity for each size in turn.
 */
export function OrderLinesTable({
  lines,
  showErrors,
  onChange,
  onRemove,
  onRatePress,
}: OrderLinesTableProps) {
  const colors = useThemeColors();
  const groups = groupOrderLines(lines);
  const ordered = groups.flatMap((group) => group.lines);
  const inputs = useRef(new Map<string, ComponentRef<typeof RNTextInput>>());
  const total = totalsOf(lines);

  function register(variantId: string) {
    return (input: ComponentRef<typeof RNTextInput> | null): void => {
      if (input === null) inputs.current.delete(variantId);
      else inputs.current.set(variantId, input);
    };
  }

  function focusBelow(variantId: string): void {
    const next = ordered[ordered.findIndex((line) => line.variantId === variantId) + 1];
    if (next !== undefined) inputs.current.get(next.variantId)?.focus();
  }

  const lastId = ordered[ordered.length - 1]?.variantId;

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
        <Text variant="caption" tone="subtle" className={cn('text-center', QTY_CELL)}>
          Qty
        </Text>
        <Text variant="caption" tone="subtle" className={cn('text-right', RATE_CELL)}>
          Rate
        </Text>
        <View className={cn('ml-1', REMOVE_CELL)} />
      </View>

      {groups.map((group) => {
        const sum = totalsOf(group.lines);
        return (
          <View key={group.key}>
            <View
              className="flex-row items-center gap-3 border-t border-border bg-surface-secondary px-3 py-2"
              accessible
              accessibilityLabel={[
                group.articleName,
                group.articleNo,
                `${formatCount(sum.pieces)} ${plural(sum.pieces, 'piece')}`,
                formatPaise(sum.paise),
              ]
                .filter((part) => part !== '')
                .join(', ')}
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
              <View className="items-end">
                <Text variant="caption" tone="muted">
                  {formatCount(sum.pieces)} pcs
                </Text>
                <Text variant="bodySm" weight="semibold">
                  {formatPaise(sum.paise)}
                </Text>
              </View>
            </View>

            {group.lines.map((line, index) => {
              const last = line.variantId === lastId;
              const quantity = parseQuantity(line.quantity);
              const ratePaise = inputToPaise(line.unitPrice);
              const rate = ratePaise === null ? '—' : formatPaise(ratePaise);
              return (
                <View
                  key={line.variantId}
                  className={cn(
                    'flex-row items-center gap-2 px-3 py-1',
                    index > 0 && 'border-t border-border',
                  )}
                >
                  <Text variant="bodySm" className="flex-1" numberOfLines={2}>
                    {line.variantLabel || line.sku || '—'}
                  </Text>
                  <CellInput
                    widthClass={QTY_CELL}
                    align="center"
                    value={line.quantity}
                    onChangeText={(value) => onChange(line.variantId, { quantity: value })}
                    keyboardType="number-pad"
                    inputMode="numeric"
                    accessibilityLabel={`Quantity for ${line.label}`}
                    invalid={showErrors && (quantity === null || quantity < 1)}
                    errorHint="Enter a whole number, 1 or more"
                    last={last}
                    onNext={() => focusBelow(line.variantId)}
                    inputRef={register(line.variantId)}
                  />
                  {onRatePress === undefined ? (
                    <Text
                      variant="bodySm"
                      numberOfLines={1}
                      className={cn('text-right', RATE_CELL)}
                      accessibilityLabel={`Rate for ${line.label}, ${rate}`}
                    >
                      {rate}
                    </Text>
                  ) : (
                    <Pressable
                      onPress={() => onRatePress(line.variantId)}
                      accessibilityRole="button"
                      accessibilityLabel={`Rate for ${line.label}, ${rate}`}
                      accessibilityHint="Changes the rate"
                      className={cn(
                        'h-touch-min flex-row items-center justify-end gap-1 rounded-xs',
                        RATE_CELL,
                      )}
                    >
                      <Text variant="bodySm" numberOfLines={1} className="shrink">
                        {rate}
                      </Text>
                      <Ionicons name="create-outline" size={14} color={colors.muted} />
                    </Pressable>
                  )}
                  <IconButton
                    icon="close"
                    size="xs"
                    variant="destructive"
                    accessibilityLabel={`Remove ${line.label}`}
                    onPress={() => onRemove(line.variantId)}
                    className="ml-1"
                  />
                </View>
              );
            })}
          </View>
        );
      })}

      <View
        className="flex-row items-center justify-between gap-3 border-t border-border px-3 py-3"
        accessible
        accessibilityLabel={`Subtotal, ${lines.length} ${plural(lines.length, 'item')}, ${formatCount(total.pieces)} ${plural(total.pieces, 'piece')}, ${formatPaise(total.paise)}`}
      >
        <View>
          <Text variant="bodySm" weight="semibold">
            Subtotal
          </Text>
          <Text variant="caption" tone="subtle">
            {lines.length} {plural(lines.length, 'item')} · {formatCount(total.pieces)} pcs
          </Text>
        </View>
        <Text variant="body" weight="semibold">
          {formatPaise(total.paise)}
        </Text>
      </View>
    </Card>
  );
}

interface CellInputProps {
  widthClass: string;
  align: 'center' | 'right';
  value: string;
  onChangeText: (value: string) => void;
  keyboardType: 'number-pad' | 'decimal-pad';
  inputMode: 'numeric' | 'decimal';
  accessibilityLabel: string;
  invalid: boolean;
  errorHint: string;
  /** The last line's fields close the keyboard instead of moving on. */
  last: boolean;
  onNext: () => void;
  inputRef: (input: ComponentRef<typeof RNTextInput> | null) => void;
}

/**
 * A table cell's number field: the outlined text field's 4px outline and focus
 * ring, without its floating label, which the column heading replaces.
 */
function CellInput({
  widthClass,
  align,
  value,
  onChangeText,
  keyboardType,
  inputMode,
  accessibilityLabel,
  invalid,
  errorHint,
  last,
  onNext,
  inputRef,
}: CellInputProps) {
  const colors = useThemeColors();
  const [focused, setFocused] = useState(false);

  return (
    <View className={cn('relative h-touch-min justify-center px-2', widthClass)}>
      <View
        pointerEvents="none"
        className={cn(
          'absolute inset-0 rounded-xs',
          focused ? 'border-2' : 'border',
          invalid ? 'border-destructive' : focused ? 'border-primary' : 'border-border-strong',
        )}
      />
      <SheetTextInput
        ref={inputRef}
        value={value}
        onChangeText={onChangeText}
        keyboardType={keyboardType}
        inputMode={inputMode}
        selectTextOnFocus
        returnKeyType={last ? 'done' : 'next'}
        submitBehavior={last ? 'blurAndSubmit' : 'submit'}
        onSubmitEditing={last ? undefined : onNext}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={invalid ? errorHint : undefined}
        selectionColor={Platform.OS === 'android' ? `${colors.primary}40` : colors.primary}
        cursorColor={colors.primary}
        style={{
          padding: 0,
          fontSize: typography.body.fontSize,
          lineHeight: typography.body.lineHeight,
          color: colors.foreground,
          textAlign: align,
          fontVariant: ['tabular-nums'],
        }}
      />
    </View>
  );
}
