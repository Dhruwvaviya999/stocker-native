import { Pressable } from 'react-native';

import { cn } from '@/lib/cn';

import { Text } from './text';

export interface ChipProps {
  label: string;
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
  /** Overrides the visible label for screen readers. */
  accessibilityLabel?: string;
}

/**
 * One selectable chip in a row of choices — filters and small option sets
 * (location, size type). Selection is announced through `accessibilityState`.
 * 8px corners (M3 small), not a pill: pills are buttons, so a row of chips
 * must not read as a row of buttons.
 */
export function Chip({ label, selected, disabled = false, onPress, accessibilityLabel }: ChipProps) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      accessibilityLabel={accessibilityLabel ?? label}
      className={cn(
        'min-h-touch-min justify-center rounded-sm border px-4 py-2',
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
