import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Text } from '@/components/ui';
import { cn } from '@/lib/cn';

export interface FieldProps {
  label?: string;
  required?: boolean;
  error?: string;
  hint?: string;
  children: ReactNode;
  className?: string;
}

/**
 * Label / hint / error chrome shared by every form control (text input, select,
 * date picker, quantity stepper, ...). Controls render as `children` so this
 * wrapper is implemented exactly once.
 *
 * No height is reserved for the message row — the layout shifts when an error
 * appears, which is cheaper than permanent dead space under every field.
 */
export function Field({ label, required = false, error, hint, children, className }: FieldProps) {
  return (
    <View className={cn('w-full', className)}>
      {label ? (
        <Text
          variant="label"
          tone="muted"
          weight="medium"
          className="mb-1.5"
          // The asterisk is a visual marker only — screen readers get the word.
          accessibilityLabel={required ? `${label}, required` : undefined}
        >
          {label}
          {required ? (
            <Text variant="label" tone="destructive" weight="medium">
              {' *'}
            </Text>
          ) : null}
        </Text>
      ) : null}

      {children}

      {/* M3 supporting text: 4px under the field, aligned with its content. */}
      {error ? (
        <Text
          variant="caption"
          tone="destructive"
          className="px-[16px] pt-[4px]"
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
        >
          {error}
        </Text>
      ) : hint ? (
        <Text variant="caption" tone="subtle" className="px-[16px] pt-[4px]">
          {hint}
        </Text>
      ) : null}
    </View>
  );
}
