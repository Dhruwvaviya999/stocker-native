import type { ComponentRef, Ref } from 'react';
import { useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  TextInput as RNTextInput,
  View,
  type TextInputProps as RNTextInputProps,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { Field } from '@/components/form/field';
import { Pressable, Text } from '@/components/ui';
import { MIN_TOUCH_TARGET } from '@/constants/theme';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

type IoniconName = keyof typeof Ionicons.glyphMap;

// Derived from the props rather than imported: React Native renames the focus /
// blur event types between releases, these follow whatever the installed version uses.
type FocusHandler = NonNullable<RNTextInputProps['onFocus']>;
type BlurHandler = NonNullable<RNTextInputProps['onBlur']>;

const ICON_SIZE = 20;
/** Grows the icon's box out to the 44pt minimum touch target. */
const ICON_HIT_SLOP = (MIN_TOUCH_TARGET - ICON_SIZE) / 2;

/** M3 motion: a short, decelerating move for the label. */
const LABEL_FLOAT_MS = 150;
/** The label rests at body size (16px) and floats at 12px. */
const FLOATED_SCALE = 0.75;
/**
 * The label rests 16px down the 56px field, centred, and floats 8px from the
 * top. The field's height and padding are px classes for the same reason: rem
 * is 14px on native, which would move the text but not these offsets.
 */
const LABEL_REST_TOP = 16;
const FLOAT_LIFT = -8;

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
 * Material 3 filled text field. Hint and error sit below it, from `Field`.
 *
 * FILLED, NOT OUTLINED. An outlined field's floating label has to cut a gap in
 * the outline, painted in the colour of whatever is behind the field; forms
 * here sit on cards and on tinted screens alike, so that gap would show. The
 * filled field's label floats inside its own container and needs no cut.
 *
 * The label rests inside the field like a placeholder and floats up when the
 * field is focused or holds a value. The placeholder itself only shows while
 * focused, so the two never overlap. Focus is drawn as a 2px indicator laid
 * over the 1px one, so focusing never shifts the layout; an error keeps the
 * destructive indicator and label even while focused.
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

  const [progress] = useState(() => new Animated.Value(floated ? 1 : 0));

  useEffect(() => {
    let cancelled = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduceMotion) => {
      if (cancelled) return;
      Animated.timing(progress, {
        toValue: floated ? 1 : 0,
        duration: reduceMotion ? 0 : LABEL_FLOAT_MS,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    });
    return () => {
      cancelled = true;
    };
  }, [floated, progress]);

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

  const labelTone = hasError ? 'destructive' : focused ? 'primary' : 'muted';

  return (
    <Field error={error} hint={hint} className={containerClassName}>
      <View
        className={cn(
          'min-h-[56px] flex-row items-center rounded-t-xs border-b bg-surface-secondary px-[16px]',
          hasError ? 'border-destructive' : disabled ? 'border-border' : 'border-border-strong',
          disabled && 'opacity-60',
        )}
      >
        {leftIcon ? (
          <View className="mr-3">
            <Ionicons name={leftIcon} size={ICON_SIZE} color={colors.muted} />
          </View>
        ) : null}

        <View
          className={cn(
            'flex-1 justify-end self-stretch',
            hasLabel ? 'pb-[8px] pt-[24px]' : 'py-[16px]',
          )}
        >
          <RNTextInput
            ref={ref}
            // While the label rests inside the field it IS the prompt; the
            // placeholder appears only once the field is focused.
            placeholderTextColor={!hasLabel || focused ? colors.subtle : 'transparent'}
            selectionColor={colors.primary}
            autoCorrect={secure ? false : undefined}
            {...rest}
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
            // it announced — and it must win over `hint`, since `Field` hides
            // the hint whenever an error is showing.
            accessibilityHint={accessibilityHint ?? (hasError ? error : hint)}
            accessibilityState={{ disabled }}
            className={cn('p-0 text-body', disabled ? 'text-muted' : 'text-foreground', className)}
          />

          {hasLabel ? (
            <Animated.View
              pointerEvents="none"
              style={{
                position: 'absolute',
                top: LABEL_REST_TOP,
                left: 0,
                right: 0,
                transformOrigin: 'left top',
                transform: [
                  {
                    translateY: progress.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0, FLOAT_LIFT],
                    }),
                  },
                  {
                    scale: progress.interpolate({
                      inputRange: [0, 1],
                      outputRange: [1, FLOATED_SCALE],
                    }),
                  },
                ],
              }}
            >
              <Text
                variant="body"
                tone={labelTone}
                numberOfLines={1}
                // The asterisk is a visual marker only — screen readers get the word.
                accessibilityLabel={required ? `${label}, required` : undefined}
              >
                {label}
                {required ? (
                  <Text variant="body" tone="destructive">
                    {' *'}
                  </Text>
                ) : null}
              </Text>
            </Animated.View>
          ) : null}
        </View>

        {secure ? (
          <Pressable
            onPress={() => setRevealed((current) => !current)}
            disabled={disabled}
            hitSlop={ICON_HIT_SLOP}
            accessibilityRole="button"
            accessibilityLabel={revealed ? 'Hide password' : 'Show password'}
            accessibilityState={{ disabled }}
            className="ml-3 active:opacity-60"
          >
            <Ionicons
              name={revealed ? 'eye-off-outline' : 'eye-outline'}
              size={ICON_SIZE}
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
            className="ml-3 active:opacity-60"
          >
            <Ionicons name={rightIcon} size={ICON_SIZE} color={colors.muted} />
          </Pressable>
        ) : rightIcon ? (
          <View className="ml-3">
            <Ionicons name={rightIcon} size={ICON_SIZE} color={colors.muted} />
          </View>
        ) : null}

        {/* The focus indicator: 2px, laid over the 1px one so nothing moves. */}
        {focused || hasError ? (
          <View
            pointerEvents="none"
            className={cn(
              'absolute -bottom-px left-0 right-0 h-[2px]',
              hasError ? 'bg-destructive' : 'bg-primary',
            )}
          />
        ) : null}
      </View>
    </Field>
  );
}
