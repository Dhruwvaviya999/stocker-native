import { useState } from 'react';
import { View } from 'react-native';

import { IconButton, Pressable, Text } from '@/components/ui';
import { cn } from '@/lib/cn';

const DAYS_IN_WEEK = 7;

/** 1 Jan 2023 was a Sunday: the seven days from it give the weekday initials. */
const WEEKDAY_INITIALS = Array.from({ length: DAYS_IN_WEEK }, (_, index) =>
  new Date(2023, 0, 1 + index).toLocaleDateString(undefined, { weekday: 'narrow' }),
);

/**
 * The day's 40px circle plus 2px of slop reaches the 44px touch target. The
 * circle and its 44px cell are px, not rem (h-10 is 35pt on native), so this
 * holds on iOS and Android, and on web, where Pressable draws the slop that
 * react-native-web ignores.
 */
const DAY_HIT_SLOP = 2;

/** Local midnight of the day a date falls on. */
function startOfDay(date: Date): Date {
  const midnight = new Date(date);
  midnight.setHours(0, 0, 0, 0);
  return midnight;
}

function sameDay(a: Date | null, b: Date | null): boolean {
  return (
    a !== null &&
    b !== null &&
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * A month as rows of seven days, Sunday first. Days of the neighbouring months
 * are `null`, so every row keeps its seven columns.
 */
export function monthWeeks(year: number, month: number): (Date | null)[][] {
  const cells: (Date | null)[] = Array.from(
    { length: new Date(year, month, 1).getDay() },
    () => null,
  );
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  for (let day = 1; day <= daysInMonth; day++) cells.push(new Date(year, month, day));
  while (cells.length % DAYS_IN_WEEK !== 0) cells.push(null);

  const weeks: (Date | null)[][] = [];
  for (let index = 0; index < cells.length; index += DAYS_IN_WEEK) {
    weeks.push(cells.slice(index, index + DAYS_IN_WEEK));
  }
  return weeks;
}

export interface DateRangeCalendarProps {
  /** First day of the range, or null before anything is picked. */
  start: Date | null;
  /** Last day of the range (included), or null while only the first is picked. */
  end: Date | null;
  onChange: (start: Date | null, end: Date | null) => void;
  /** The last day that can be picked, e.g. today for a report. */
  maxDate?: Date;
}

/**
 * Material 3 date range picker: a month grid, tapped twice.
 *
 * The first tap picks the first day, the second the last; a tap before the
 * first day swaps them, and a third tap starts again. The days between sit on
 * a tonal band, the two ends are filled circles and today is outlined. Days
 * after `maxDate` cannot be picked.
 *
 * Every day is a button named with its full date ("Saturday, 1 August 2026"),
 * so a screen reader never has to read the grid's columns to know the weekday.
 */
export function DateRangeCalendar({ start, end, onChange, maxDate }: DateRangeCalendarProps) {
  const [today] = useState(() => startOfDay(new Date()));
  const [shown, setShown] = useState(() => {
    const reference = end ?? start ?? today;
    return { year: reference.getFullYear(), month: reference.getMonth() };
  });

  const max = maxDate === undefined ? null : startOfDay(maxDate);
  const ranged = start !== null && end !== null && !sameDay(start, end);
  const canGoForward =
    max === null || new Date(shown.year, shown.month + 1, 1).getTime() <= max.getTime();

  function step(months: number): void {
    const next = new Date(shown.year, shown.month + months, 1);
    setShown({ year: next.getFullYear(), month: next.getMonth() });
  }

  function pick(day: Date): void {
    if (start === null || end !== null) onChange(day, null);
    else if (day.getTime() < start.getTime()) onChange(day, start);
    else onChange(start, day);
  }

  return (
    <View className="gap-1">
      <View className="flex-row items-center justify-between">
        <Text variant="heading" accessibilityRole="header" accessibilityLiveRegion="polite">
          {new Date(shown.year, shown.month, 1).toLocaleDateString(undefined, {
            month: 'long',
            year: 'numeric',
          })}
        </Text>
        <View className="flex-row">
          <IconButton
            icon="chevron-back"
            accessibilityLabel="Previous month"
            onPress={() => step(-1)}
          />
          <IconButton
            icon="chevron-forward"
            accessibilityLabel="Next month"
            disabled={!canGoForward}
            onPress={() => step(1)}
          />
        </View>
      </View>

      {/* Decorative: every day already says its weekday in its accessible name. */}
      <View
        className="flex-row"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {WEEKDAY_INITIALS.map((initial, index) => (
          <View key={index} className="h-8 flex-1 items-center justify-center">
            <Text variant="caption" tone="muted">
              {initial}
            </Text>
          </View>
        ))}
      </View>

      {monthWeeks(shown.year, shown.month).map((week, weekIndex) => (
        <View key={weekIndex} className="flex-row">
          {week.map((day, dayIndex) => {
            if (day === null) return <View key={dayIndex} className="h-[44px] flex-1" />;

            const isStart = sameDay(day, start);
            const isEnd = sameDay(day, end);
            const isEdge = isStart || isEnd;
            const isBetween =
              ranged &&
              start !== null &&
              end !== null &&
              day.getTime() > start.getTime() &&
              day.getTime() < end.getTime();
            const isToday = sameDay(day, today);
            const disabled = max !== null && day.getTime() > max.getTime();

            return (
              <View key={dayIndex} className="h-[44px] flex-1 items-center justify-center">
                {ranged && (isBetween || isEdge) ? (
                  <View
                    className={cn(
                      'absolute bottom-[2px] top-[2px] bg-primary-subtle',
                      isStart ? 'left-1/2 right-0' : isEnd ? 'left-0 right-1/2' : 'left-0 right-0',
                    )}
                  />
                ) : null}
                <Pressable
                  onPress={() => pick(day)}
                  disabled={disabled}
                  hitSlop={DAY_HIT_SLOP}
                  ripple={isEdge ? 'primaryForeground' : 'foreground'}
                  accessibilityRole="button"
                  accessibilityLabel={`${day.toLocaleDateString(undefined, {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                  })}${isToday ? ', today' : ''}`}
                  accessibilityState={{ selected: isEdge || isBetween, disabled }}
                  className={cn(
                    'h-[40px] w-[40px] items-center justify-center rounded-full',
                    isEdge ? 'bg-primary' : isToday ? 'border border-primary' : undefined,
                    disabled && 'opacity-40',
                  )}
                >
                  <Text
                    variant="bodySm"
                    tone={isEdge ? 'inverse' : isToday ? 'primary' : 'default'}
                  >
                    {String(day.getDate())}
                  </Text>
                </Pressable>
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}
