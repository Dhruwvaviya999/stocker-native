import { Switch, View } from 'react-native';

import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import { Text } from './text';

/**
 * A labelled on/off row.
 *
 * ============ WHY THE NATIVE `Switch` ============
 * Because a switch is one of the few controls every platform already has a
 * correct, accessible, familiar implementation of. A hand-rolled pressable
 * would need to reproduce the platform's toggle semantics, its focus ring, its
 * reduced-motion behaviour and its screen-reader announcement ("switch, on") —
 * and would get at least one of them subtly wrong.
 *
 * The whole ROW is the target rather than just the switch: a 32-pixel toggle is
 * an awkward thing to hit on a phone, and the label beside it is the obvious
 * place to aim for.
 * ================================================
 */
export interface ToggleRowProps {
  label: string;
  /** One line under the label. Say what turning it OFF means, not what it is. */
  description?: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  className?: string;
}

export function ToggleRow({
  label,
  description,
  value,
  onValueChange,
  disabled = false,
  className,
}: ToggleRowProps) {
  const colors = useThemeColors();

  return (
    <View
      className={cn(
        'min-h-touch-min flex-row items-center justify-between gap-4 py-2',
        disabled && 'opacity-50',
        className,
      )}
    >
      <View className="flex-1 gap-0.5">
        <Text variant="body" weight="medium">
          {label}
        </Text>
        {description === undefined ? null : (
          <Text variant="caption" tone="subtle">
            {description}
          </Text>
        )}
      </View>

      <Switch
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        accessibilityLabel={label}
        accessibilityHint={description}
        trackColor={{ false: colors.border, true: colors.primary }}
        thumbColor={colors.surface}
      />
    </View>
  );
}
