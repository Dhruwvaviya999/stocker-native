import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable, View } from 'react-native';

import { Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

const ICON_SIZE = 20;
const CHEVRON_SIZE = 16;

export interface InventoryAttentionCardProps {
  lowStockPositions: number;
  outOfStockPositions: number;
  /**
   * How many positions have a reorder point at all.
   *
   * REQUIRED, not optional, because it is what makes a zero honest. "Nothing is
   * running low" and "nobody has said what low means" are different facts, and
   * a card that could not tell them apart would present the second as the
   * first.
   */
  reorderPolicyPositions: number;
  onPress: () => void;
}

/**
 * Builds the sentence, separately from the rendering so it can be asserted.
 *
 * Reads as somebody would say it: the urgent number first, the count of items
 * rather than a percentage, and the singular where the singular is correct —
 * "1 items" is the kind of thing that makes people distrust a number.
 */
export function attentionSummary(low: number, out: number): string {
  const parts: string[] = [];
  if (out > 0) parts.push(`${String(out)} out of stock`);
  if (low > 0) parts.push(`${String(low)} running low`);
  return parts.join(' · ');
}

export function InventoryAttentionCard({
  lowStockPositions,
  outOfStockPositions,
  reorderPolicyPositions,
  onPress,
}: InventoryAttentionCardProps) {
  const colors = useThemeColors();

  const total = lowStockPositions + outOfStockPositions;
  const urgent = outOfStockPositions > 0;
  const watching = reorderPolicyPositions > 0;

  // Three states, and each says something different. The middle one is the
  // reason this component exists.
  const { icon, tint, title, detail } = urgent
    ? {
        icon: 'alert-circle' as const,
        tint: colors.destructive,
        title: attentionSummary(lowStockPositions, outOfStockPositions),
        detail: 'Tap to see what needs restocking',
      }
    : total > 0
      ? {
          icon: 'alert-circle-outline' as const,
          tint: colors.warning,
          title: attentionSummary(lowStockPositions, outOfStockPositions),
          detail: 'Tap to see what needs restocking',
        }
      : watching
        ? {
            icon: 'checkmark-circle-outline' as const,
            tint: colors.success,
            title: 'Nothing is running low',
            detail: `Watching ${String(reorderPolicyPositions)} position${reorderPolicyPositions === 1 ? '' : 's'}`,
          }
        : {
            icon: 'help-circle-outline' as const,
            tint: colors.subtle,
            title: 'No reorder points set',
            detail: 'Set one on a stock position to be told when it runs low',
          };

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${detail}`}
      accessibilityHint="Opens the low stock list"
      className={cn(
        'min-h-touch-min flex-row items-center gap-3 rounded-lg border border-border px-3 py-3',
        'active:bg-surface-secondary',
      )}
    >
      <Ionicons name={icon} size={ICON_SIZE} color={tint} />

      <View className="flex-1 gap-0.5">
        <Text variant="bodySm" weight="semibold" numberOfLines={1}>
          {title}
        </Text>
        <Text variant="caption" tone="subtle" numberOfLines={1}>
          {detail}
        </Text>
      </View>

      <Ionicons name="chevron-forward" size={CHEVRON_SIZE} color={colors.subtle} />
    </Pressable>
  );
}
