import Ionicons from '@expo/vector-icons/Ionicons';
import { View } from 'react-native';

import { Badge, Card, Pressable, Text } from '@/components/ui';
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

// Column widths, shared by the heading and every row so the columns line up.
const TYPE_CELL = 'w-[56px] text-center';
const PRICE_CELL = 'w-[84px] text-right';
const CHEVRON_SIZE = 16;
const CHEVRON_CELL = 'w-[16px]';

export interface VariantsTableProps {
  variants: readonly ProductVariant[];
  /** Makes each row open the variant editor. Without it the rows are plain text. */
  onEdit?: (variant: ProductVariant) => void;
}

/**
 * A product's variants as a table: one compact row per size under its colour,
 * with its size type and the price it sells at (any override already applied by
 * the server). A deactivated variant keeps its place in the run, dimmed.
 */
export function VariantsTable({ variants, onEdit }: VariantsTableProps) {
  const groups = groupByColour(variants);
  const editable = onEdit !== undefined;

  return (
    <Card variant="outlined" padding="none" className="overflow-hidden">
      <View
        className="flex-row items-center gap-2 px-4 py-2"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Text variant="caption" tone="subtle" className="flex-1">
          Size
        </Text>
        <Text variant="caption" tone="subtle" className={TYPE_CELL}>
          Type
        </Text>
        <Text variant="caption" tone="subtle" className={PRICE_CELL}>
          Price
        </Text>
        {editable ? <View className={CHEVRON_CELL} /> : null}
      </View>

      {groups.map((group) => {
        const sizes = `${formatCount(group.variants.length)} ${plural(group.variants.length, 'size')}`;
        return (
          <View key={group.key}>
            <View
              accessible
              accessibilityLabel={`${group.colour}, ${sizes}`}
              className="flex-row items-center gap-3 border-t border-border bg-surface-secondary px-4 py-2"
            >
              <Text variant="bodySm" weight="semibold" numberOfLines={1} className="flex-1">
                {group.colour}
              </Text>
              <Text variant="caption" tone="muted">
                {sizes}
              </Text>
            </View>

            {group.variants.map((variant, index) => (
              <VariantRow
                key={variant.id}
                variant={variant}
                divided={index > 0}
                {...(onEdit === undefined ? {} : { onPress: () => onEdit(variant) })}
              />
            ))}
          </View>
        );
      })}
    </Card>
  );
}

interface VariantRowProps {
  variant: ProductVariant;
  divided: boolean;
  onPress?: () => void;
}

function VariantRow({ variant, divided, onPress }: VariantRowProps) {
  const colors = useThemeColors();
  const editable = onPress !== undefined;
  const price = formatPaise(variant.effectiveSellingPricePaise);
  const name = formatVariantLabel(variant);
  const size = variant.size?.trim() ?? '';

  return (
    <Pressable
      onPress={onPress}
      disabled={!editable}
      accessibilityRole={editable ? 'button' : 'text'}
      accessibilityLabel={[
        name === '' ? variant.sku : name,
        price,
        variant.isActive ? '' : 'inactive',
      ]
        .filter((part) => part !== '')
        .join(', ')}
      accessibilityHint={editable ? 'Opens the variant editor' : undefined}
      className={cn(
        'min-h-touch-min flex-row items-center gap-2 px-4 py-2',
        editable && 'active:bg-surface-secondary',
        divided && 'border-t border-border',
        !variant.isActive && 'opacity-60',
      )}
    >
      <View className="flex-1 flex-row items-center gap-2">
        <Text variant="bodySm" weight="medium" numberOfLines={1} className="shrink">
          {size === '' ? '—' : size}
        </Text>
        {variant.isActive ? null : <Badge label="Inactive" tone="neutral" />}
      </View>
      <Text variant="bodySm" tone="muted" className={TYPE_CELL}>
        {SIZE_TYPE_LABEL[variant.sizeType]}
      </Text>
      <Text variant="bodySm" weight="medium" numberOfLines={1} className={PRICE_CELL}>
        {price}
      </Text>
      {editable ? (
        <Ionicons name="chevron-forward" size={CHEVRON_SIZE} color={colors.subtle} />
      ) : null}
    </Pressable>
  );
}
