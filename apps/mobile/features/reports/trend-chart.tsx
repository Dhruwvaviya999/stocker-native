import { useMemo, useState } from 'react';
import { View } from 'react-native';

import { Pressable, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

/**
 * A column chart, built from plain views.
 *
 * WHY COLUMNS AND NOT A LINE. Every series in this app is a set of DISCRETE
 * buckets — Monday's takings, Tuesday's takings — and a line drawn between them
 * asserts a continuity that does not exist: it implies a value at half past
 * Tuesday, which is not a thing the data has. Columns say what is true, that
 * each bucket is its own measured quantity.
 *
 * WHY NO CHARTING LIBRARY. Every option is a native module, which means a
 * rebuilt dev client and a rebuilt APK for a bar chart. This is a few dozen
 * views with a percentage height, it renders identically on Android, iOS and
 * web, and it adds nothing to the bundle. The trade would be worth making for
 * something a library does genuinely better — axes with real scales, zoom,
 * dense scatter — and none of that is what a phone dashboard needs.
 *
 * BOUNDED BY CONSTRUCTION. The API coarsens its buckets until a series fits in
 * 400 points and says which bucket it used, so this never receives the thousands
 * of points that would make a view-per-column a bad idea.
 */

const DEFAULT_HEIGHT = 148;
/** Enough to be visible when a bucket has a tiny but non-zero value. */
const MIN_VISIBLE_PERCENT = 2;

export interface TrendSeries {
  key: string;
  label: string;
  /** A theme colour, resolved by the caller. */
  color: string;
}

export interface TrendPoint {
  /** The axis tick. Kept very short. */
  label: string;
  /** The unambiguous version, shown when the column is pressed. */
  fullLabel: string;
  /** One value per series, in the same order. */
  values: number[];
}

export interface TrendChartProps {
  points: readonly TrendPoint[];
  series: readonly TrendSeries[];
  /** How a value reads in the tooltip and on the axis. */
  formatValue: (value: number) => string;
  height?: number;
  /** Accessible name for the chart as a whole. */
  label: string;
}

/**
 * The axis ticks to actually draw.
 *
 * A daily chart of a month has 30 buckets and room for about six labels, so
 * every nth is drawn and the rest are omitted. Drawing all of them produces an
 * unreadable smear that is worse than no axis at all.
 *
 * The FIRST and LAST are always kept, because between them they say what period
 * the chart covers — which is the one thing an axis has to communicate.
 */
function visibleTicks(count: number, maxTicks = 6): Set<number> {
  if (count <= maxTicks) {
    return new Set(Array.from({ length: count }, (_, index) => index));
  }

  const step = Math.ceil(count / maxTicks);
  const ticks = new Set<number>();
  for (let index = 0; index < count; index += step) ticks.add(index);
  ticks.add(count - 1);

  return ticks;
}

export function TrendChart({
  points,
  series,
  formatValue,
  height = DEFAULT_HEIGHT,
  label,
}: TrendChartProps) {
  const colors = useThemeColors();
  const [selected, setSelected] = useState<number | null>(null);

  const { peak, floor } = useMemo(() => {
    const all = points.flatMap((point) => point.values);
    return {
      peak: Math.max(0, ...all),
      // Negative values are real — a written-off adjustment is one — so the
      // chart makes room for them rather than clipping them to zero.
      floor: Math.min(0, ...all),
    };
  }, [points]);

  const span = peak - floor;
  const ticks = visibleTicks(points.length);

  /*
   * Where zero sits, as a fraction of the plot height from the bottom. With no
   * negative values this is 0 and every column grows from the floor, which is
   * the ordinary case; with them, the baseline lifts and columns grow both ways
   * from it.
   */
  const zeroFraction = span === 0 ? 0 : -floor / span;

  const active = selected === null ? null : (points[selected] ?? null);

  return (
    <View className="gap-3" accessibilityLabel={label}>
      {/* ------------------------------------------------------------- */}
      {/* Readout                                                       */}
      {/* ------------------------------------------------------------- */}

      {/*
        Fixed height whether or not anything is selected, so pressing a column
        does not push the rest of the screen down. A chart that reflows under
        the thumb reading it is a chart nobody presses twice.
      */}
      <View className="min-h-[38px] justify-center">
        {active === null ? (
          <Text variant="caption" tone="subtle">
            Tap a column for its figures
          </Text>
        ) : (
          <View className="gap-0.5">
            <Text variant="caption" tone="muted" weight="medium">
              {active.fullLabel}
            </Text>
            <View className="flex-row flex-wrap items-center gap-x-4 gap-y-0.5">
              {series.map((entry, seriesIndex) => (
                <View key={entry.key} className="flex-row items-center gap-1.5">
                  <View
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: entry.color }}
                  />
                  <Text variant="caption" tone="default" weight="medium">
                    {formatValue(active.values[seriesIndex] ?? 0)}
                  </Text>
                </View>
              ))}
            </View>
          </View>
        )}
      </View>

      {/* ------------------------------------------------------------- */}
      {/* Plot                                                          */}
      {/* ------------------------------------------------------------- */}

      <View style={{ height }} className="flex-row items-stretch">
        {/* The only two gridlines worth drawing: the peak and the baseline.
            More would be decoration competing with the data. */}
        <View className="justify-between pr-2">
          <Text variant="caption" tone="subtle">
            {formatValue(peak)}
          </Text>
          <Text variant="caption" tone="subtle">
            {formatValue(floor)}
          </Text>
        </View>

        <View className="flex-1">
          <View
            className="absolute left-0 right-0 border-t border-border"
            style={{ top: 0 }}
          />
          {/* `as const` and no `String()`: a template literal over a NUMBER
              infers `${number}%`, which React Native accepts as a
              DimensionValue. Stringifying first widens it to `${string}%`,
              which it does not. */}
          <View
            className="absolute left-0 right-0 border-t border-border"
            style={{ bottom: `${zeroFraction * 100}%` as const }}
          />

          <View className="h-full flex-row items-end gap-[3px]">
            {points.map((point, index) => {
              const isSelected = selected === index;

              return (
                <Pressable
                  key={point.fullLabel}
                  onPress={() => setSelected(isSelected ? null : index)}
                  accessibilityRole="button"
                  accessibilityLabel={`${point.fullLabel}: ${point.values
                    .map((value, seriesIndex) => `${series[seriesIndex]?.label ?? ''} ${formatValue(value)}`)
                    .join(', ')}`}
                  accessibilityState={{ selected: isSelected }}
                  className="h-full flex-1 justify-end"
                  // The whole column height is the target, not just the bar, so
                  // a quiet day is as easy to press as a busy one.
                  hitSlop={{ top: 4, bottom: 4 }}
                >
                  <View
                    className="h-full flex-row items-end justify-center gap-[2px]"
                    style={{ opacity: selected === null || isSelected ? 1 : 0.45 }}
                  >
                    {series.map((entry, seriesIndex) => {
                      const value = point.values[seriesIndex] ?? 0;
                      const magnitude = span === 0 ? 0 : Math.abs(value) / span;
                      const percent =
                        value === 0 ? 0 : Math.max(MIN_VISIBLE_PERCENT, magnitude * 100);

                      return (
                        <View
                          key={entry.key}
                          className={cn(
                            'flex-1 rounded-t-[2px]',
                            // Negative columns hang from the baseline, so their
                            // rounding belongs at the other end.
                            value < 0 && 'rounded-b-[2px] rounded-t-none',
                          )}
                          style={{
                            height: `${percent}%` as const,
                            backgroundColor: value === 0 ? colors.border : entry.color,
                            // A negative column hangs BELOW the baseline, so it
                            // is pushed down by its own height from it.
                            marginBottom:
                              value < 0
                                ? (`${Math.max(0, zeroFraction * 100 - percent)}%` as const)
                                : (`${zeroFraction * 100}%` as const),
                          }}
                        />
                      );
                    })}
                  </View>
                </Pressable>
              );
            })}
          </View>
        </View>
      </View>

      {/* ------------------------------------------------------------- */}
      {/* Axis                                                          */}
      {/* ------------------------------------------------------------- */}

      <View className="flex-row gap-[3px] pl-[34px]">
        {points.map((point, index) => (
          <View key={`tick-${point.fullLabel}`} className="flex-1 items-center">
            {ticks.has(index) ? (
              <Text variant="caption" tone="subtle" numberOfLines={1}>
                {point.label}
              </Text>
            ) : null}
          </View>
        ))}
      </View>

      {/* A legend only when there is more than one series to tell apart. */}
      {series.length > 1 ? (
        <View className="flex-row flex-wrap items-center gap-x-4 gap-y-1">
          {series.map((entry) => (
            <View key={entry.key} className="flex-row items-center gap-1.5">
              <View className="h-2 w-2 rounded-full" style={{ backgroundColor: entry.color }} />
              <Text variant="caption" tone="muted">
                {entry.label}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
