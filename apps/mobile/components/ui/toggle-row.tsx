import { useState } from 'react';
import { View } from 'react-native';

import { cn } from '@/lib/cn';

import { Pressable } from './pressable';
import { SwitchTrack } from './switch';
import { Text } from './text';

/**
 * A labelled on/off row with a Material 3 switch.
 *
 * The whole ROW is the control, not just the switch: it carries the switch role
 * and its checked state, so a screen reader reads "Low stock, switch, on" once,
 * and the label is as good a place to tap as the 52px track beside it.
 */
export interface ToggleRowProps {
  label: string;
  /** One short line under the label, only when the label alone is ambiguous. */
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
  const [pressed, setPressed] = useState(false);

  return (
    <Pressable
      onPress={() => onValueChange(!value)}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      disabled={disabled}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityHint={description}
      accessibilityState={{ checked: value, disabled }}
      className={cn('min-h-touch-min flex-row items-center justify-between gap-4 py-2', className)}
    >
      <View className={cn('flex-1 gap-0.5', disabled && 'opacity-40')}>
        <Text variant="body" weight="medium">
          {label}
        </Text>
        {description === undefined ? null : (
          <Text variant="caption" tone="subtle">
            {description}
          </Text>
        )}
      </View>

      <SwitchTrack value={value} pressed={pressed} disabled={disabled} />
    </Pressable>
  );
}
