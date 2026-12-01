import { useState } from 'react';
import { ScrollView, View } from 'react-native';

import { DateRangeCalendar } from '@/components/form';
import { BottomSheet } from '@/components/overlay';
import { Button, Chip, Text } from '@/components/ui';

import {
  customRange,
  describeRange,
  PRESET_CHIPS,
  PRESET_LABEL,
  resolvePreset,
  type ReportRange,
} from './period';

export interface PeriodPickerProps {
  value: ReportRange;
  onChange: (range: ReportRange) => void;
}

/**
 * Choosing the period a report covers.
 *
 * SIX CHIPS AND A CUSTOM SHEET. The chips are the answer nine times out of ten
 * and cost one tap; the sheet, a Material 3 range calendar, is there for the
 * tenth. Picking days on a calendar replaced typing YYYY-MM-DD, which nobody
 * at a shop counter should have to do.
 *
 * THE CUSTOM RANGE IS INCLUSIVE OF BOTH DAYS PICKED. Somebody choosing 1 Aug to
 * 3 Aug means three days of trading. The exclusive upper bound the API wants is
 * derived in `customRange`, so the off-by-one lives in one tested function
 * rather than in the head of whoever reads the screen.
 */
export function PeriodPicker({ value, onChange }: PeriodPickerProps) {
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState<Date | null>(null);
  const [end, setEnd] = useState<Date | null>(null);
  const [today] = useState(() => new Date());

  /** Opens the sheet on the period being shown, so adjusting it is one tap away. */
  function openCustom(): void {
    setStart(value.from);
    // The stored bound is exclusive; the calendar marks the last INCLUDED day.
    setEnd(new Date(value.to.getTime() - 86_400_000));
    setOpen(true);
  }

  function applyCustom(): void {
    if (start === null) return;
    // A first day on its own is a one-day report.
    onChange(customRange(start, end ?? start));
    setOpen(false);
  }

  return (
    <View className="gap-2">
      {/*
        Outside the gutter so the chips scroll edge to edge — a row that stops
        short of the screen edge reads as clipped rather than scrollable.
      */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }}
        className="grow-0"
      >
        {PRESET_CHIPS.map((preset) => {
          const selected = value.preset === preset;

          return (
            <Chip
              key={preset}
              label={PRESET_LABEL[preset]}
              selected={selected}
              onPress={() => onChange(resolvePreset(preset))}
            />
          );
        })}

        <Chip
          label="Custom"
          accessibilityLabel="Custom period"
          icon="calendar-outline"
          selected={value.preset === 'CUSTOM'}
          onPress={openCustom}
        />
      </ScrollView>

      {/* Always shown, so the chart above is never unlabelled about WHEN. */}
      <Text variant="caption" tone="subtle" className="px-gutter">
        {describeRange(value)}
      </Text>

      <BottomSheet visible={open} onClose={() => setOpen(false)} title="Custom period">
        <View className="gap-4 pb-2">
          <Text variant="title" accessibilityLiveRegion="polite">
            {start === null
              ? 'Pick the first day'
              : describeRange(customRange(start, end ?? start))}
          </Text>

          <DateRangeCalendar
            start={start}
            end={end}
            maxDate={today}
            onChange={(nextStart, nextEnd) => {
              setStart(nextStart);
              setEnd(nextEnd);
            }}
          />

          {/* Said plainly, because an exclusive end date is the single most
              common way a range report is misread. */}
          <Text variant="caption" tone="subtle">
            Tap the first day, then the last. Both days are included; one day on its own reports
            just that day.
          </Text>

          <Button label="Apply" onPress={applyCustom} disabled={start === null} fullWidth />
        </View>
      </BottomSheet>
    </View>
  );
}
