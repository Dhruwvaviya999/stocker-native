import { memo } from 'react';
import { Pressable, View } from 'react-native';

import { Card, Divider, Text } from '@/components/ui';
import { cn } from '@/lib/cn';

export interface RankingRow {
  /** Stable across renders; also the React key. */
  id: string;
  title: string;
  subtitle?: string;
  /** The figure the list is ranked by, already formatted. */
  primary: string;
  /** A second, quieter figure. */
  secondary?: string;
  /** A short warning worth seeing on the row — "30 returned". */
  caution?: string;
  onPress?: () => void;
}

export interface RankingListProps {
  rows: readonly RankingRow[];
}

/** Fixed so the titles align down the column; a ranking that jitters is hard to scan. */
const RANK_WIDTH = 'w-5';

function RankingRowView({ row, position }: { row: RankingRow; position: number }) {
  const body = (
    <View className="min-h-touch-min flex-row items-center gap-3 px-4 py-3">
      {/* The position, quiet and fixed-width so the titles align down the column.
          A ranking whose names do not line up is much harder to scan. */}
      <Text variant="caption" tone="subtle" weight="medium" className={RANK_WIDTH}>
        {position}
      </Text>

      <View className="flex-1 gap-0.5">
        <Text variant="bodySm" weight="medium" numberOfLines={1}>
          {row.title}
        </Text>
        {row.subtitle === undefined ? null : (
          <Text variant="caption" tone="subtle" numberOfLines={1}>
            {row.subtitle}
          </Text>
        )}
        {row.caution === undefined ? null : (
          <Text variant="caption" tone="warning" numberOfLines={1}>
            {row.caution}
          </Text>
        )}
      </View>

      <View className="items-end">
        <Text variant="bodySm" weight="semibold">
          {row.primary}
        </Text>
        {row.secondary === undefined ? null : (
          <Text variant="caption" tone="subtle">
            {row.secondary}
          </Text>
        )}
      </View>
    </View>
  );

  return row.onPress === undefined ? (
    body
  ) : (
    <Pressable
      onPress={row.onPress}
      accessibilityRole="button"
      accessibilityLabel={`${String(position)}. ${row.title}, ${row.primary}`}
      className={cn('active:bg-surface-secondary')}
    >
      {body}
    </Pressable>
  );
}

const Row = memo(RankingRowView);

/**
 * A compact numbered ranking.
 *
 * Deliberately not a chart. Ten items with a figure each is a LIST — a bar chart
 * of the same data uses far more vertical space to convey the same order, and
 * makes the actual numbers harder to read rather than easier.
 *
 * Rows navigate only where the target screen already exists; a row whose target
 * has no route simply does not carry `onPress`, rather than being a button that
 * does nothing.
 */
export function RankingList({ rows }: RankingListProps) {
  return (
    <Card padding="none">
      {rows.map((row, index) => (
        <View key={row.id}>
          {index === 0 ? null : <Divider />}
          <Row row={row} position={index + 1} />
        </View>
      ))}
    </Card>
  );
}
