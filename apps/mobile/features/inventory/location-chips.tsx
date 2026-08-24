import { Pressable, ScrollView, View } from 'react-native';

import { Text } from '@/components/ui';
import { cn } from '@/lib/cn';

import { LOCATION_LABEL, LOCATION_OPTIONS, type InventoryLocation } from './types';

export interface LocationChipsProps {
  /** `null` is "All", which is a real choice rather than the absence of one. */
  value: InventoryLocation | null;
  onChange: (value: InventoryLocation | null) => void;
  /** Drops the "All" chip, for forms where stock must go somewhere specific. */
  includeAll?: boolean;
  /** Rendered disabled rather than hidden — see the comment below. */
  disabledValues?: readonly InventoryLocation[];
  className?: string;
}

interface ChipProps {
  label: string;
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
}

function Chip({ label, selected, disabled, onPress }: ChipProps) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      accessibilityLabel={label}
      className={cn(
        'min-h-touch-min justify-center rounded-full border px-4 py-2',
        selected ? 'border-primary bg-primary-subtle' : 'border-border bg-surface',
        !selected && !disabled && 'active:bg-surface-secondary',
        disabled && 'opacity-40',
      )}
    >
      <Text
        variant="label"
        weight={selected ? 'semibold' : 'medium'}
        tone={selected ? 'primary' : 'muted'}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * The location filter, as a row of chips.
 *
 * Chips rather than a dropdown because there are two locations and this is the
 * filter people change most — one tap versus open-scan-tap-dismiss, on the
 * screen they are standing in front of a shelf using.
 *
 * A disabled option is shown GREYED, NOT HIDDEN. On the transfer form the
 * source location is unselectable as a destination, and removing it would make
 * the row silently reflow under the user's thumb between renders.
 */
export function LocationChips({
  value,
  onChange,
  includeAll = true,
  disabledValues = [],
  className,
}: LocationChipsProps) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      // Chips must never wrap into a second line that pushes the list down.
      contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }}
      className={cn('grow-0', className)}
    >
      <View className="flex-row gap-2">
        {includeAll ? (
          <Chip
            label="All"
            selected={value === null}
            disabled={false}
            onPress={() => {
              onChange(null);
            }}
          />
        ) : null}

        {LOCATION_OPTIONS.map((location) => (
          <Chip
            key={location}
            label={LOCATION_LABEL[location]}
            selected={value === location}
            disabled={disabledValues.includes(location)}
            onPress={() => {
              onChange(location);
            }}
          />
        ))}
      </View>
    </ScrollView>
  );
}
