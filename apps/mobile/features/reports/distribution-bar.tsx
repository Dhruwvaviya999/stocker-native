import { View } from 'react-native';

import { Card, Divider, Text } from '@/components/ui';
import { LOCATION_LABEL } from '@/features/inventory/types';
import { useThemeColors } from '@/lib/theme';

import { formatCount } from './format';
import type { LocationStock } from './types';

export interface DistributionBarProps {
  byLocation: readonly LocationStock[];
  totalUnits: number;
}

/**
 * Where the stock is sitting.
 *
 * A SINGLE STACKED BAR plus a figure per location, which is the least ambiguous
 * way to show two or three parts of one whole. A donut would need a legend to be
 * readable at this size and would make the numbers harder to compare; separate
 * bars would lose the sense that these add up to everything the business has.
 *
 * THE NUMBERS ARE THE POINT AND THE BAR IS THE GLOSS. Somebody deciding whether
 * to move stock needs "1,204 at the Shop", not an angle they have to estimate —
 * so the counts are full size and the bar is four pixels tall.
 */
export function DistributionBar({ byLocation, totalUnits }: DistributionBarProps) {
  const colors = useThemeColors();

  // `info` for the first location and a neutral for the rest: the shop floor is
  // where the emphasis belongs, and a different hue per location would be a
  // rainbow that carries no meaning. Not `primary`: this is data, not an action.
  const shade = (index: number): string => (index === 0 ? colors.info : colors.borderStrong);

  return (
    <Card padding="md" className="gap-3">
      <View className="flex-row items-end justify-between">
        <Text variant="bodySm" tone="muted">
          Total units
        </Text>
        <Text variant="title" weight="bold">
          {formatCount(totalUnits)}
        </Text>
      </View>

      {totalUnits === 0 ? (
        // An empty warehouse gets a flat rule rather than a bar of zero-width
        // segments, which would render as nothing at all and read as a bug.
        <View className="h-1.5 rounded-full bg-surface-secondary" />
      ) : (
        <View className="h-1.5 flex-row overflow-hidden rounded-full bg-surface-secondary">
          {byLocation.map((row, index) =>
            row.units === 0 ? null : (
              <View
                key={row.location}
                style={{ flex: row.units, backgroundColor: shade(index) }}
              />
            ),
          )}
        </View>
      )}

      <View className="gap-2">
        {byLocation.map((row, index) => (
          <View key={row.location} className="gap-2">
            {index === 0 ? null : <Divider />}
            <View className="flex-row items-center gap-2">
              <View
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: shade(index) }}
              />
              <Text variant="bodySm" className="flex-1">
                {LOCATION_LABEL[row.location]}
              </Text>
              <Text variant="caption" tone="subtle">
                {/* Zero total gives 0%, never a division error. */}
                {row.percentage}%
              </Text>
              <Text variant="bodySm" weight="semibold" className="w-20 text-right">
                {formatCount(row.units)}
              </Text>
            </View>
          </View>
        ))}
      </View>
    </Card>
  );
}
