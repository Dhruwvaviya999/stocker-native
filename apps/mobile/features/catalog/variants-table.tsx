import Ionicons from '@expo/vector-icons/Ionicons';
import { View } from 'react-native';

import { Card, Pressable, Text, type TextTone, type TextWeight } from '@/components/ui';
import {
  LOCATION_LABEL,
  LOCATION_OPTIONS,
  PERSISTED_STOCK_STATE_LABEL,
  type Inventory,
  type InventoryLocation,
  type PersistedStockState,
} from '@/features/inventory/types';
import { cn } from '@/lib/cn';
import { formatCount, formatPaise, plural } from '@/lib/format';
import { useThemeColors } from '@/lib/theme';

import type { ProductVariant } from './types';
import { compareVariants, formatVariantLabel, SIZE_TYPE_LABEL } from './variant-label';

interface ColourGroup {
  key: string;
  colour: string;
  variants: ProductVariant[];
}

/**
 * The variants under their colour, colours A to Z, each colour's sizes in their
 * run: SMALL before BIG, then by size, the order the order tables use.
 */
function groupByColour(variants: readonly ProductVariant[]): ColourGroup[] {
  const groups: ColourGroup[] = [];
  for (const variant of [...variants].sort(compareVariants)) {
    const colour = variant.color?.trim() ?? '';
    const key = colour.toLowerCase();
    const last = groups[groups.length - 1];
    if (last !== undefined && last.key === key) last.variants.push(variant);
    else groups.push({ key, colour: colour === '' ? 'No colour' : colour, variants: [variant] });
  }
  return groups;
}

/**
 * The product's stock: its inventory positions once they have loaded. A variant
 * with no position at a location holds none there.
 */
export type VariantsStock = readonly Inventory[] | 'loading' | 'unavailable';

/** The stock columns' content: positions by variant and location, or why there are none. */
type StockColumns = ReadonlyMap<string, Inventory> | 'loading' | 'unavailable';

function slotOf(variantId: string, location: InventoryLocation): string {
  return `${variantId}:${location}`;
}

function stockColumns(stock: VariantsStock): StockColumns {
  if (typeof stock === 'string') return stock;
  const held = new Map<string, Inventory>();
  for (const position of stock) {
    if (position.product !== null) {
      held.set(slotOf(position.product.variantId, position.location), position);
    }
  }
  return held;
}

const PLACEHOLDER: Readonly<Record<'loading' | 'unavailable', string>> = {
  loading: '…',
  unavailable: '—',
};

/**
 * A figure's colour is the state the server stored with its quantity, never one
 * worked out here: amber at or below the min stock, red when it ran out.
 */
const STATE_TONE: Readonly<Record<PersistedStockState, TextTone>> = {
  NORMAL: 'default',
  LOW: 'warning',
  OUT_OF_STOCK: 'destructive',
};

function unitsAt(
  variants: readonly ProductVariant[],
  held: ReadonlyMap<string, Inventory>,
  location: InventoryLocation,
): number {
  return variants.reduce(
    (sum, variant) => sum + (held.get(slotOf(variant.id, location))?.quantity ?? 0),
    0,
  );
}

/** "3 at Shop", with the state when it needs attention: "0 at Godown, out of stock". */
function spokenFigure(position: Inventory | undefined, location: InventoryLocation): string {
  const figure = `${formatCount(position?.quantity ?? 0)} at ${LOCATION_LABEL[location]}`;
  return position === undefined || position.stockState === 'NORMAL'
    ? figure
    : `${figure}, ${PERSISTED_STOCK_STATE_LABEL[position.stockState].toLowerCase()}`;
}

// Column widths, shared by every row so the columns line up.
const TYPE_WIDTH = 'w-[44px]';
const STOCK_WIDTH: Readonly<Record<InventoryLocation, string>> = {
  SHOP: 'w-[40px]',
  GODOWN: 'w-[52px]',
};
const PRICE_WIDTH = 'w-[64px]';
const CHEVRON_SIZE = 16;
const CHEVRON_WIDTH = 'w-[16px]';

export interface VariantsTableProps {
  variants: readonly ProductVariant[];
  /** Makes each row open the variant editor. Without it the rows are plain text. */
  onEdit?: (variant: ProductVariant) => void;
  /** Adds a Shop and a Godown column. Left out for someone who may not see stock. */
  stock?: VariantsStock;
}

/**
 * A product's variants as a table: one compact row per size under its colour,
 * with what Shop and Godown hold of it and the price it sells at (any override
 * already applied by the server). Each colour's heading carries its totals, and
 * a last row the product's when there is more than one colour.
 *
 * The Type column shows only when some size is SMALL: every other is BIG. A
 * deactivated variant keeps its place in the run, dimmed, with its stock.
 */
export function VariantsTable({ variants, onEdit, stock }: VariantsTableProps) {
  const groups = groupByColour(variants);
  const editable = onEdit !== undefined;
  const showType = variants.some((variant) => variant.sizeType === 'SMALL');
  const columns = stock === undefined ? undefined : stockColumns(stock);

  return (
    <Card variant="outlined" padding="none" className="overflow-hidden">
      <View
        className="flex-row items-center gap-2 px-3 py-2"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Text variant="caption" tone="subtle" className="flex-1">
          Size
        </Text>
        {showType ? (
          <Text variant="caption" tone="subtle" className={cn(TYPE_WIDTH, 'text-center')}>
            Type
          </Text>
        ) : null}
        {columns === undefined
          ? null
          : LOCATION_OPTIONS.map((location) => (
              <Text
                key={location}
                variant="caption"
                tone="subtle"
                numberOfLines={1}
                className={cn(STOCK_WIDTH[location], 'text-right')}
              >
                {LOCATION_LABEL[location]}
              </Text>
            ))}
        <Text variant="caption" tone="subtle" className={cn(PRICE_WIDTH, 'text-right')}>
          Price
        </Text>
        {editable ? <View className={CHEVRON_WIDTH} /> : null}
      </View>

      {groups.map((group) => (
        <View key={group.key}>
          <SummaryRow
            title={group.colour}
            caption={`${formatCount(group.variants.length)} ${plural(group.variants.length, 'size')}`}
            variants={group.variants}
            columns={columns}
            editable={editable}
            className="bg-surface-secondary"
          />

          {group.variants.map((variant, index) => (
            <VariantRow
              key={variant.id}
              variant={variant}
              divided={index > 0}
              showType={showType}
              columns={columns}
              {...(onEdit === undefined ? {} : { onPress: () => onEdit(variant) })}
            />
          ))}
        </View>
      ))}

      {columns !== undefined && groups.length > 1 ? (
        <SummaryRow title="Total" variants={variants} columns={columns} editable={editable} />
      ) : null}
    </Card>
  );
}

interface StockCellProps {
  location: InventoryLocation;
  text: string;
  tone: TextTone;
  weight: TextWeight;
}

function StockCell({ location, text, tone, weight }: StockCellProps) {
  return (
    <Text
      variant="bodySm"
      weight={weight}
      tone={tone}
      numberOfLines={1}
      className={cn(STOCK_WIDTH[location], 'text-right')}
    >
      {text}
    </Text>
  );
}

interface SummaryRowProps {
  title: string;
  caption?: string;
  variants: readonly ProductVariant[];
  columns: StockColumns | undefined;
  editable: boolean;
  className?: string;
}

/** A colour's heading, or the product's total row: the units at each location, in their columns. */
function SummaryRow({ title, caption, variants, columns, editable, className }: SummaryRowProps) {
  const spokenTotals =
    columns === undefined || typeof columns === 'string'
      ? []
      : LOCATION_OPTIONS.map(
          (location) =>
            `${formatCount(unitsAt(variants, columns, location))} at ${LOCATION_LABEL[location]}`,
        );

  return (
    <View
      accessible
      accessibilityLabel={[title, caption ?? '', ...spokenTotals]
        .filter((part) => part !== '')
        .join(', ')}
      className={cn('flex-row items-center gap-2 border-t border-border px-3 py-2', className)}
    >
      <View className="flex-1">
        <Text variant="bodySm" weight="semibold" numberOfLines={1}>
          {title}
        </Text>
        {caption === undefined ? null : (
          <Text variant="caption" tone="subtle" numberOfLines={1}>
            {caption}
          </Text>
        )}
      </View>
      {columns === undefined ? null : (
        <>
          {LOCATION_OPTIONS.map((location) => (
            <StockCell
              key={location}
              location={location}
              weight="semibold"
              text={
                typeof columns === 'string'
                  ? PLACEHOLDER[columns]
                  : formatCount(unitsAt(variants, columns, location))
              }
              tone={typeof columns === 'string' ? 'subtle' : 'default'}
            />
          ))}
          <View className={PRICE_WIDTH} />
          {editable ? <View className={CHEVRON_WIDTH} /> : null}
        </>
      )}
    </View>
  );
}

interface VariantRowProps {
  variant: ProductVariant;
  divided: boolean;
  showType: boolean;
  columns: StockColumns | undefined;
  onPress?: () => void;
}

function VariantRow({ variant, divided, showType, columns, onPress }: VariantRowProps) {
  const colors = useThemeColors();
  const editable = onPress !== undefined;
  const price = formatPaise(variant.effectiveSellingPricePaise);
  const name = formatVariantLabel(variant);
  const size = variant.size?.trim() ?? '';
  const spokenStock =
    columns === undefined || columns === 'unavailable'
      ? []
      : columns === 'loading'
        ? ['checking stock']
        : LOCATION_OPTIONS.map((location) =>
            spokenFigure(columns.get(slotOf(variant.id, location)), location),
          );

  return (
    <Pressable
      onPress={onPress}
      disabled={!editable}
      accessibilityRole={editable ? 'button' : 'text'}
      accessibilityLabel={[
        name === '' ? variant.sku : name,
        ...spokenStock,
        price,
        variant.isActive ? '' : 'inactive',
      ]
        .filter((part) => part !== '')
        .join(', ')}
      accessibilityHint={editable ? 'Opens the variant editor' : undefined}
      className={cn(
        'min-h-touch-min flex-row items-center gap-2 px-3 py-2',
        editable && 'active:bg-surface-secondary',
        divided && 'border-t border-border',
        !variant.isActive && 'opacity-60',
      )}
    >
      <View className="flex-1">
        <Text variant="bodySm" weight="medium" numberOfLines={1}>
          {size === '' ? '—' : size}
        </Text>
        {variant.isActive ? null : (
          <Text variant="caption" tone="muted" numberOfLines={1}>
            Inactive
          </Text>
        )}
      </View>
      {showType ? (
        <Text variant="caption" tone="muted" className={cn(TYPE_WIDTH, 'text-center')}>
          {SIZE_TYPE_LABEL[variant.sizeType]}
        </Text>
      ) : null}
      {columns === undefined
        ? null
        : LOCATION_OPTIONS.map((location) => {
            const position =
              typeof columns === 'string' ? undefined : columns.get(slotOf(variant.id, location));
            return (
              <StockCell
                key={location}
                location={location}
                weight="medium"
                text={
                  typeof columns === 'string'
                    ? PLACEHOLDER[columns]
                    : formatCount(position?.quantity ?? 0)
                }
                // No position: nothing was ever held there.
                tone={position === undefined ? 'subtle' : STATE_TONE[position.stockState]}
              />
            );
          })}
      <Text variant="bodySm" numberOfLines={1} className={cn(PRICE_WIDTH, 'text-right')}>
        {price}
      </Text>
      {editable ? (
        <Ionicons name="chevron-forward" size={CHEVRON_SIZE} color={colors.subtle} />
      ) : null}
    </Pressable>
  );
}
