import { View } from 'react-native';

import { cn } from '@/lib/cn';

/* Material 3 radio button: a 20px ring, 2px stroke, a 10px dot when selected. */
const RING = 20;
const STROKE = 2;
const DOT = 10;

export interface RadioMarkProps {
  selected: boolean;
  disabled?: boolean;
}

/**
 * The radio button as drawn. The row around it is the control: it carries
 * `accessibilityRole="radio"` and the checked state, so this is hidden from
 * screen readers.
 */
export function RadioMark({ selected, disabled = false }: RadioMarkProps) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className={cn(
        'items-center justify-center rounded-full',
        selected ? 'border-primary' : 'border-muted',
        disabled && 'opacity-40',
      )}
      style={{ width: RING, height: RING, borderWidth: STROKE }}
    >
      {selected ? (
        <View className="rounded-full bg-primary" style={{ width: DOT, height: DOT }} />
      ) : null}
    </View>
  );
}
