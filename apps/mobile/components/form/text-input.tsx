import type { ComponentRef, Ref } from 'react';
import { useState } from 'react';
import { Platform, TextInput as RNTextInput, type TextInputProps as RNTextInputProps } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { Field } from '@/components/form/field';
import { FIELD_ICON_SIZE, FieldFrame } from '@/components/form/field-frame';
import { SheetTextInput } from '@/components/overlay';
import { Pressable } from '@/components/ui';
import { MIN_TOUCH_TARGET, typography } from '@/constants/theme';
import { useThemeColors } from '@/lib/theme';

type IoniconName = keyof typeof Ionicons.glyphMap;

// Derived from the props rather than imported: React Native renames the focus /
// blur event types between releases, these follow whatever the installed version uses.
type FocusHandler = NonNullable<RNTextInputProps['onFocus']>;
type BlurHandler = NonNullable<RNTextInputProps['onBlur']>;

/** Grows an icon's box out to the 44pt minimum touch target. */
const ICON_HIT_SLOP = (MIN_TOUCH_TARGET - FIELD_ICON_SIZE) / 2;
/** A multi-line field shows this many lines before it scrolls. */
const DEFAULT_LINES = 3;

export interface TextInputProps extends Omit<RNTextInputProps, 'style'> {
  label?: string;
  error?: string;
  hint?: string;
  required?: boolean;
  leftIcon?: IoniconName;
  rightIcon?: IoniconName;
  onRightIconPress?: () => void;
  /** Text before the value while the field is focused or filled, e.g. a currency sign. */
  prefix?: string;
  /** Text after the value while the field is focused or filled, e.g. a percent sign. */
  suffix?: string;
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
 * Material 3 outlined text field. The frame, label and notch are `FieldFrame`;
 * hint and error sit below, from `Field`.
 *
 * The label rests inside the field like a placeholder and floats onto the
 * outline when the field is focused or holds a value. The placeholder itself
 * only shows while focused, so the two never overlap. Focus thickens the outline
 * to 2px without moving anything; an error keeps the outline and label red,
 * focused or not.
 */
export function TextInput({
  label,
  error,
  hint,
  required,
  leftIcon,
  rightIcon,
  onRightIconPress,
  prefix,
  suffix,
  secure = false,
  containerClassName,
  className,
  editable = true,
  secureTextEntry,
  multiline = false,
  numberOfLines,
  onFocus,
  onBlur,
  onChangeText,
  value,
  defaultValue,
  accessibilityLabel,
  accessibilityHint,
  ref,
  ...rest
}: TextInputProps) {
  const colors = useThemeColors();
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);
  // Only consulted when the field is uncontrolled (no `value`).
  const [typed, setTyped] = useState(() => (defaultValue ?? '').length > 0);

  const disabled = editable === false;
  const hasError = typeof error === 'string' && error.length > 0;
  const hasLabel = label !== undefined && label !== '';
  const filled = value === undefined ? typed : value.length > 0;
  const floated = focused || filled;
  const lines = multiline ? Math.max(1, numberOfLines ?? DEFAULT_LINES) : 1;

  const handleFocus: FocusHandler = (event) => {
    setFocused(true);
    onFocus?.(event);
  };

  const handleBlur: BlurHandler = (event) => {
    setFocused(false);
    onBlur?.(event);
  };

  const handleChangeText = (text: string): void => {
    if (value === undefined) setTyped(text.length > 0);
    onChangeText?.(text);
  };

  const leading = leftIcon ? (
    <Ionicons name={leftIcon} size={FIELD_ICON_SIZE} color={colors.muted} />
  ) : undefined;

  const trailing = secure ? (
    <Pressable
      onPress={() => setRevealed((current) => !current)}
      disabled={disabled}
      hitSlop={ICON_HIT_SLOP}
      accessibilityRole="button"
      accessibilityLabel={revealed ? 'Hide password' : 'Show password'}
      accessibilityState={{ disabled }}
      className="active:opacity-60"
    >
      <Ionicons
        name={revealed ? 'eye-off-outline' : 'eye-outline'}
        size={FIELD_ICON_SIZE}
        color={colors.muted}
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
      className="active:opacity-60"
    >
      <Ionicons name={rightIcon} size={FIELD_ICON_SIZE} color={colors.muted} />
    </Pressable>
  ) : rightIcon ? (
    <Ionicons name={rightIcon} size={FIELD_ICON_SIZE} color={colors.muted} />
  ) : undefined;

  return (
    <Field error={error} hint={hint} className={containerClassName}>
      <FieldFrame
        label={label}
        required={required}
        floated={floated}
        focused={focused}
        error={hasError}
        disabled={disabled}
        leading={leading}
        trailing={trailing}
        prefix={prefix}
        suffix={suffix}
        multiline={multiline}
      >
        <SheetTextInput
          ref={ref}
          // While the label rests inside the field it IS the prompt; the
          // placeholder appears only once the field is focused.
          placeholderTextColor={!hasLabel || focused ? colors.subtle : 'transparent'}
          // Android paints the selection highlight opaque: at full ink it would
          // hide the text, so it gets a 25% tint. iOS tints its own selection
          // and uses the colour for the caret, so it takes the ink as is.
          selectionColor={Platform.OS === 'android' ? `${colors.primary}40` : colors.primary}
          cursorColor={colors.primary}
          autoCorrect={secure ? false : undefined}
          {...rest}
          multiline={multiline}
          numberOfLines={numberOfLines}
          textAlignVertical={multiline ? 'top' : 'center'}
          value={value}
          defaultValue={defaultValue}
          onChangeText={handleChangeText}
          editable={editable}
          secureTextEntry={secure ? !revealed : secureTextEntry}
          onFocus={handleFocus}
          onBlur={handleBlur}
          accessibilityLabel={accessibilityLabel ?? label}
          // The error lives in a sibling node, which VoiceOver never reads as
          // part of the field. Folding it into the hint is what actually gets
          // it announced, and it must win over `hint`, since `Field` hides the
          // hint whenever an error is showing.
          accessibilityHint={accessibilityHint ?? (hasError ? error : hint)}
          accessibilityState={{ disabled }}
          className={className}
          // Inline, not classes: inside a sheet the input is a gesture-handler
          // component, and the type must land exactly where the frame expects it.
          style={{
            padding: 0,
            fontSize: typography.body.fontSize,
            lineHeight: typography.body.lineHeight,
            minHeight: typography.body.lineHeight * lines,
            color: disabled ? colors.muted : colors.foreground,
          }}
        />
      </FieldFrame>
    </Field>
  );
}
