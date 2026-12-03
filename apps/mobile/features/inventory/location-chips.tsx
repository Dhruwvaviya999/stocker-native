import { ScrollView, View } from 'react-native';

import { Chip } from '@/components/ui';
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
  /** Horizontal scroll with edge gutters, for list toolbars. Off in a sheet or form. */
  scrollable?: boolean;
  className?: string;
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
  scrollable = true,
  className,
}: LocationChipsProps) {
  const chips = (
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
  );

  if (!scrollable) {
    return <View className={className}>{chips}</View>;
  }

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      // Chips must never wrap into a second line that pushes the list down.
      contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }}
      className={cn('grow-0', className)}
    >
      {chips}
    </ScrollView>
  );
}
