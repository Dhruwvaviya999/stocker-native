import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';

import { TextInput } from '@/components/form';
import { BottomSheet } from '@/components/overlay';
import { Button, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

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

/** `2026-08-25` — the one format a typed date field can be unambiguous in. */
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function parseDay(value: string): Date | null {
  if (!ISO_DAY.test(value.trim())) return null;

  // Split rather than `new Date(string)`: a bare `YYYY-MM-DD` is parsed as UTC
  // midnight by the spec, which lands on the previous day for anybody west of
  // Greenwich. Constructing from parts gives LOCAL midnight, which is what the
  // person typing it meant.
  const [year, month, day] = value.trim().split('-').map(Number) as [number, number, number];
  const date = new Date(year, month - 1, day);

  return Number.isNaN(date.getTime()) ||
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1
    ? null
    : date;
}

function toDayInput(date: Date): string {
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;
}

/**
 * Choosing the period a report covers.
 *
 * SIX CHIPS AND A CUSTOM SHEET. The chips are the answer nine times out of ten
 * and cost one tap; the sheet is there for the tenth. A full calendar component
 * would be a lot of surface — month grids, swipe gestures, range highlighting —
 * for a screen where "30 days" is almost always what was wanted.
 *
 * THE CUSTOM RANGE IS INCLUSIVE OF BOTH DAYS TYPED. Somebody entering 1 Aug to
 * 3 Aug means three days of trading. The exclusive upper bound the API wants is
 * derived in `customRange`, so the off-by-one lives in one tested function
 * rather than in the head of whoever reads the screen.
 */
export function PeriodPicker({ value, onChange }: PeriodPickerProps) {
  const colors = useThemeColors();
  const [open, setOpen] = useState(false);
  const [fromText, setFromText] = useState(() => toDayInput(value.from));
  const [toText, setToText] = useState(() =>
    // The stored bound is exclusive; the field shows the last INCLUDED day.
    toDayInput(new Date(value.to.getTime() - 86_400_000)),
  );

  const parsedFrom = parseDay(fromText);
  const parsedTo = parseDay(toText);
  const customValid = parsedFrom !== null && parsedTo !== null;

  function applyCustom(): void {
    if (parsedFrom === null || parsedTo === null) return;
    onChange(customRange(parsedFrom, parsedTo));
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
            <Pressable
              key={preset}
              onPress={() => onChange(resolvePreset(preset))}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={PRESET_LABEL[preset]}
              className={cn(
                'min-h-touch-min justify-center rounded-full border px-4 py-2',
                selected ? 'border-primary bg-primary-subtle' : 'border-border bg-surface',
                !selected && 'active:bg-surface-secondary',
              )}
            >
              <Text
                variant="label"
                weight={selected ? 'semibold' : 'medium'}
                tone={selected ? 'primary' : 'muted'}
              >
                {PRESET_LABEL[preset]}
              </Text>
            </Pressable>
          );
        })}

        <Pressable
          onPress={() => setOpen(true)}
          accessibilityRole="button"
          accessibilityState={{ selected: value.preset === 'CUSTOM' }}
          accessibilityLabel="Custom period"
          className={cn(
            'min-h-touch-min flex-row items-center gap-1.5 rounded-full border px-4 py-2',
            value.preset === 'CUSTOM'
              ? 'border-primary bg-primary-subtle'
              : 'border-border bg-surface active:bg-surface-secondary',
          )}
        >
          <Ionicons
            name="calendar-outline"
            size={14}
            color={value.preset === 'CUSTOM' ? colors.primary : colors.muted}
          />
          <Text
            variant="label"
            weight={value.preset === 'CUSTOM' ? 'semibold' : 'medium'}
            tone={value.preset === 'CUSTOM' ? 'primary' : 'muted'}
          >
            Custom
          </Text>
        </Pressable>
      </ScrollView>

      {/* Always shown, so the chart above is never unlabelled about WHEN. */}
      <Text variant="caption" tone="subtle" className="px-gutter">
        {describeRange(value)}
      </Text>

      <BottomSheet visible={open} onClose={() => setOpen(false)} title="Custom period">
        <View className="gap-4 pb-2">
          <TextInput
            label="From"
            value={fromText}
            onChangeText={setFromText}
            placeholder="2026-08-01"
            autoCapitalize="none"
            keyboardType="numbers-and-punctuation"
            {...(fromText !== '' && parsedFrom === null
              ? { error: 'Use the form 2026-08-01.' }
              : {})}
          />
          <TextInput
            label="To"
            value={toText}
            onChangeText={setToText}
            placeholder="2026-08-31"
            autoCapitalize="none"
            keyboardType="numbers-and-punctuation"
            {...(toText !== '' && parsedTo === null ? { error: 'Use the form 2026-08-01.' } : {})}
          />

          {/* Said plainly, because an exclusive end date is the single most
              common way a range report is misread. */}
          <Text variant="caption" tone="subtle">
            Both days are included. Entering the same day twice reports that one day.
          </Text>

          <Button label="Apply" onPress={applyCustom} disabled={!customValid} fullWidth />
        </View>
      </BottomSheet>
    </View>
  );
}
