import type { ComponentRef, Ref } from 'react';
import { useState } from 'react';
import {
  TextInput as RNTextInput,
  View,
  type TextInputProps as RNTextInputProps,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { Field } from '@/components/form/field';
import { Pressable } from '@/components/ui';
import { MIN_TOUCH_TARGET } from '@/constants/theme';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

type IoniconName = keyof typeof Ionicons.glyphMap;

// Derived from the props rather than imported: React Native renames the focus /
// blur event types between releases, these follow whatever the installed version uses.
type FocusHandler = NonNullable<RNTextInputProps['onFocus']>;
type BlurHandler = NonNullable<RNTextInputProps['onBlur']>;

const ICON_SIZE = 18;
/** Grows the icon's 18pt box out to the 44pt minimum touch target. */
const ICON_HIT_SLOP = (MIN_TOUCH_TARGET - ICON_SIZE) / 2;

export interface TextInputProps extends Omit<RNTextInputProps, 'style'> {
  label?: string;
  error?: string;
  hint?: string;
  required?: boolean;
  leftIcon?: IoniconName;
  rightIcon?: IoniconName;
  onRightIconPress?: () => void;
  secure?: boolean;
  containerClassName?: string;
  className?: string;
  ref?: Ref<ComponentRef<typeof RNTextInput>>;
}

/**
 * The public API has no slot for a right-icon label, so derive a readable one
 * from the glyph name: "close-circle-outline" -> "close circle".
 */
function iconLabel(name: IoniconName): string {
  return name.replace(/-(outline|sharp)$/, '').replace(/-/g, ' ');
}

/**
 * Single-line text field. Label / hint / error chrome comes from `Field`.
 *
 * Focus is drawn as a primary border plus an outer tinted ring; the ring border
 * is always present (transparent at rest) so focusing never shifts layout, and
 * no shadow is involved. An error keeps the destructive border even while
 * focused.
 */
export function TextInput({
  label,
  error,
  hint,
  required,
  leftIcon,
  rightIcon,
  onRightIconPress,
  secure = false,
  containerClassName,
  className,
  editable = true,
  secureTextEntry,
  onFocus,
  onBlur,
  accessibilityLabel,
  accessibilityHint,
  ref,
  ...rest
}: TextInputProps) {
  const colors = useThemeColors();
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);

  const disabled = editable === false;
  const hasError = typeof error === 'string' && error.length > 0;

  const handleFocus: FocusHandler = (event) => {
    setFocused(true);
    onFocus?.(event);
  };

  const handleBlur: BlurHandler = (event) => {
    setFocused(false);
    onBlur?.(event);
  };

  const ringClass = focused
    ? hasError
      ? 'border-destructive/30'
      : 'border-primary/30'
    : 'border-transparent';

  const boxBorderClass = hasError
    ? 'border-destructive'
    : focused
      ? 'border-primary'
      : 'border-border-strong';

  return (
    <Field
      label={label}
      required={required}
      error={error}
      hint={hint}
      className={containerClassName}
    >
      <View className={cn('rounded-[6px] border-2', ringClass)}>
        <View
          className={cn(
            'h-touch-min flex-row items-center rounded-xs border px-3',
            disabled ? 'bg-surface-secondary' : 'bg-surface',
            boxBorderClass,
          )}
        >
          {leftIcon ? (
            <View className="mr-2">
              <Ionicons name={leftIcon} size={ICON_SIZE} color={colors.subtle} />
            </View>
          ) : null}

          <RNTextInput
            ref={ref}
            placeholderTextColor={colors.subtle}
            selectionColor={colors.primary}
            autoCorrect={secure ? false : undefined}
            {...rest}
            editable={editable}
            secureTextEntry={secure ? !revealed : secureTextEntry}
            onFocus={handleFocus}
            onBlur={handleBlur}
            accessibilityLabel={accessibilityLabel ?? label}
            // The error lives in a sibling node, which VoiceOver never reads as
            // part of the field. Folding it into the hint is what actually gets
            // it announced — and it must win over `hint`, since `Field` hides
            // the hint whenever an error is showing.
            accessibilityHint={accessibilityHint ?? (hasError ? error : hint)}
            accessibilityState={{ disabled }}
            className={cn(
              'flex-1 p-0 text-body',
              disabled ? 'text-muted' : 'text-foreground',
              className,
            )}
          />

          {secure ? (
            <Pressable
              onPress={() => setRevealed((current) => !current)}
              disabled={disabled}
              hitSlop={ICON_HIT_SLOP}
              accessibilityRole="button"
              accessibilityLabel={revealed ? 'Hide password' : 'Show password'}
              accessibilityState={{ disabled }}
              className="ml-2 active:opacity-60"
            >
              <Ionicons
                name={revealed ? 'eye-off-outline' : 'eye-outline'}
                size={ICON_SIZE}
                color={colors.subtle}
              />
            </Pressable>
          ) : rightIcon && onRightIconPress ? (
            <Pressable
              onPress={onRightIconPress}
              disabled={disabled}
              hitSlop={ICON_HIT_SLOP}
              accessibilityRole="button"
              accessibilityLabel={iconLabel(rightIcon)}
              accessibilityState={{ disabled }}
              className="ml-2 active:opacity-60"
            >
              <Ionicons name={rightIcon} size={ICON_SIZE} color={colors.subtle} />
            </Pressable>
          ) : rightIcon ? (
            <View className="ml-2">
              <Ionicons name={rightIcon} size={ICON_SIZE} color={colors.subtle} />
            </View>
          ) : null}
        </View>
      </View>
    </Field>
  );
}
