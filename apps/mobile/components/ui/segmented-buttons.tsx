import Ionicons from '@expo/vector-icons/Ionicons';
import { View } from 'react-native';

import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import { Pressable } from './pressable';
import { Text } from './text';

/** A checkmark fits beside the label up to three segments; past that they get too narrow. */
const MAX_SEGMENTS_WITH_CHECK = 3;
const CHECK_SIZE = 16;

export interface SegmentedOption<T> {
  value: T;
  /** Visible label. Must be unique within the set; it is also the React key. */
  label: string;
  /** Overrides the visible label for screen readers. */
  accessibilityLabel?: string;
}

export type SegmentedButtonsSize = 'sm' | 'md';

export interface SegmentedButtonsProps<T> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /**
   * `button` (default): switches what a screen shows, such as a filter or a
   * sort. `radio`: picks a form value, announced as checked inside a radiogroup.
   */
  role?: 'button' | 'radio';
  /** `fill` (default) shares the width equally; `hug` sizes each segment to its label. */
  width?: 'fill' | 'hug';
  /** `sm` uses caption text, for compact slots such as a report section's action. */
  size?: SegmentedButtonsSize;
  disabled?: boolean;
}

/**
 * Material 3 segmented buttons: two to five mutually exclusive options joined
 * in one pill-shaped outline. The selected segment takes the tonal fill and,
 * when there is room, a checkmark.
 *
 * Use it for a single choice that changes a view or a form value (status
 * filter, sort order, transfer direction). For a row of independent filters,
 * use Chip.
 */
export function SegmentedButtons<T>({
  options,
  value,
  onChange,
  role = 'button',
  width = 'fill',
  size = 'md',
  disabled = false,
}: SegmentedButtonsProps<T>) {
  const colors = useThemeColors();
  // Past three segments there is no room for a checkmark, and the padding
  // tightens so a word like "Purchases" fits a quarter of a phone's width.
  const roomy = options.length <= MAX_SEGMENTS_WITH_CHECK;

  return (
    <View
      accessibilityRole={role === 'radio' ? 'radiogroup' : undefined}
      className={cn(
        'flex-row overflow-hidden rounded-full border border-border-strong',
        width === 'hug' && 'self-start',
        disabled && 'opacity-50',
      )}
    >
      {options.map((option, index) => {
        const selected = option.value === value;

        return (
          <Pressable
            key={option.label}
            onPress={() => {
              if (!selected) onChange(option.value);
            }}
            disabled={disabled}
            ripple={selected ? 'primarySubtleForeground' : 'foreground'}
            accessibilityRole={role}
            accessibilityState={
              role === 'radio' ? { selected, checked: selected, disabled } : { selected, disabled }
            }
            accessibilityLabel={option.accessibilityLabel ?? option.label}
            className={cn(
              'min-h-touch-min flex-row items-center justify-center gap-1.5 py-1.5',
              roomy ? 'px-3' : 'px-2',
              width === 'fill' && 'flex-1',
              index > 0 && 'border-l border-border-strong',
              selected ? 'bg-primary-subtle' : 'active:bg-surface-secondary',
            )}
          >
            {selected && roomy ? (
              <Ionicons name="checkmark" size={CHECK_SIZE} color={colors.primarySubtleForeground} />
            ) : null}
            {/* No line limit: at a large text size a label wraps instead of losing its end. */}
            <Text
              variant={size === 'sm' ? 'caption' : 'label'}
              weight="medium"
              tone={selected ? 'onPrimarySubtle' : 'default'}
              className="shrink text-center"
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
