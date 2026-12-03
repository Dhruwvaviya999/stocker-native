import Ionicons from '@expo/vector-icons/Ionicons';
import { View } from 'react-native';

import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import type { IoniconName } from './button';
import { Pressable } from './pressable';
import { Text } from './text';

/**
 * The chip is 32px tall (M3); 6px of slop above and below reaches the 44px
 * touch target. A scroll view cuts a touch area off at its own bounds, so
 * the chip sits in its own 44px-tall box: the slop always has room,
 * whatever row it is in (a horizontal ScrollView sized to 32px would otherwise
 * clip it back to 32), and the ripple stays on the visible chip.
 */
const CHIP_HIT_SLOP = { top: 6, bottom: 6 } as const;
const ICON_SIZE = 18;

export interface ChipProps {
  label: string;
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
  /** Overrides the visible label for screen readers. */
  accessibilityLabel?: string;
  /** Leading icon while unselected. A selected chip shows a checkmark in its place. */
  icon?: IoniconName;
  /**
   * `button` (default): a filter that toggles on and off. `radio`: one choice
   * of a set, announced as checked (a product's unit, for example).
   */
  role?: 'button' | 'radio';
}

/**
 * Material 3 filter chip: one selectable chip in a row of choices — filters
 * and small option sets (location, size type, unit).
 *
 * 32px tall with 8px corners (M3 small), not a pill: pills are buttons, so a
 * row of chips must not read as a row of buttons. Selected is a tonal fill
 * with a leading checkmark and no outline, so the state shows in shape as
 * well as in colour.
 */
export function Chip({
  label,
  selected,
  disabled = false,
  onPress,
  accessibilityLabel,
  icon,
  role = 'button',
}: ChipProps) {
  const colors = useThemeColors();
  const leading: IoniconName | undefined = selected ? 'checkmark' : icon;

  return (
    <View className="min-h-touch-min items-start justify-center">
      <Pressable
        onPress={onPress}
        disabled={disabled}
        hitSlop={CHIP_HIT_SLOP}
        ripple={selected ? 'primarySubtleForeground' : 'foreground'}
        accessibilityRole={role}
        accessibilityState={
          role === 'radio' ? { selected, checked: selected, disabled } : { selected, disabled }
        }
        accessibilityLabel={accessibilityLabel ?? label}
        className={cn(
          // Minimum heights, not fixed ones: the chip grows with the system
          // text size instead of clipping its label. px, not rem (min-h-8 is
          // 28pt on native), so it is 32 and its slop reaches 44 there too.
          'min-h-[32px] flex-row items-center gap-1.5 rounded-sm border py-[4px]',
          leading === undefined ? 'px-4' : 'pl-2 pr-4',
          selected ? 'border-transparent bg-primary-subtle' : 'border-border-strong bg-surface',
          !selected && !disabled && 'active:bg-surface-secondary',
          disabled && 'opacity-40',
        )}
      >
        {leading === undefined ? null : (
          <Ionicons
            name={leading}
            size={ICON_SIZE}
            color={selected ? colors.primarySubtleForeground : colors.muted}
          />
        )}
        <Text
          variant="label"
          weight="medium"
          tone={selected ? 'onPrimarySubtle' : 'muted'}
          className="shrink"
        >
          {label}
        </Text>
      </Pressable>
    </View>
  );
}
