import { cn } from '@/lib/cn';

import { Pressable } from './pressable';
import { RadioMark } from './radio-mark';
import { Text } from './text';

export interface ChoiceRowProps {
  label: string;
  selected: boolean;
  /** Draws a divider above: every row but the first in a list. */
  divided?: boolean;
  disabled?: boolean;
  onPress: () => void;
}

/**
 * One option of a one-of-N list in a sheet or form: a leading M3 radio and the
 * label. The row is the `radio`. Wrap the rows in a `radiogroup` view.
 */
export function ChoiceRow({
  label,
  selected,
  divided = false,
  disabled = false,
  onPress,
}: ChoiceRowProps) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ selected, checked: selected, disabled }}
      className={cn(
        'min-h-touch-min flex-row items-center gap-3 px-4 py-3',
        'active:bg-surface-secondary',
        divided && 'border-t border-border',
        disabled && 'opacity-60',
      )}
    >
      <RadioMark selected={selected} />
      <Text variant="body" weight="regular" className="flex-1">
        {label}
      </Text>
    </Pressable>
  );
}
