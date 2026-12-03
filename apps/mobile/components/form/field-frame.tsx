import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, View } from 'react-native';

import { Text, useSurface } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

/*
 * Material 3 outlined text field geometry. Everything is px, not rem: rem is
 * 14px on native, and a label has to land exactly on a 1px outline.
 */
export const FIELD_HEIGHT = 56;
export const FIELD_ICON_SIZE = 20;
/** Content starts this far from the field's edge. */
const EDGE_PADDING = 16;
/** Between a leading icon and the content. */
const LEADING_GAP = 12;
/** The floated label's box starts here; its text, after the notch padding, at 16. */
const FLOATED_LEFT = 12;
/** The notch: how far the label's background reaches past its text on each side. */
const NOTCH_PADDING = 4;
/** The label rests at body size (16/24) and floats at M3 body small (12/18). */
const FLOATED_SCALE = 0.75;
const LABEL_LINE_HEIGHT = 24;
/** Resting, the label is centred in the 56px field. */
const LABEL_REST_TOP = (FIELD_HEIGHT - LABEL_LINE_HEIGHT) / 2;
/** Floated, the 18px-tall label is centred on the outline at y = 0. */
const FLOAT_LIFT = -(LABEL_REST_TOP + (LABEL_LINE_HEIGHT * FLOATED_SCALE) / 2);
/** M3 motion: a short, decelerating move for the label. */
const LABEL_FLOAT_MS = 150;

export interface FieldFrameProps {
  label?: string;
  required?: boolean;
  /** Whether the label floats to the outline: the field is focused or holds a value. */
  floated: boolean;
  focused?: boolean;
  error?: boolean;
  disabled?: boolean;
  /** Leading icon slot, FIELD_ICON_SIZE wide. */
  leading?: ReactNode;
  /** Trailing icon or icon-button slot. */
  trailing?: ReactNode;
  /** Text before the content while the label floats, e.g. a currency sign. */
  prefix?: string;
  /** Text after the content while the label floats, e.g. a percent sign. */
  suffix?: string;
  /** Aligns everything to the top, for a multi-line input. */
  multiline?: boolean;
  children: ReactNode;
  className?: string;
}

/**
 * The outlined text field's frame: outline, floating label and the notch it
 * sits in, leading and trailing slots. `TextInput` renders an input inside it;
 * the pickers render their chosen value, so a form reads as one set of fields.
 *
 * THE NOTCH. The label floats onto the outline and hides the line under it
 * with its own background, painted in the colour of whatever the field sits on
 * (`useSurface`). The outline is a separate layer under the content, so going
 * from 1px to the 2px focus stroke never moves anything.
 */
export function FieldFrame({
  label,
  required = false,
  floated,
  focused = false,
  error = false,
  disabled = false,
  leading,
  trailing,
  prefix,
  suffix,
  multiline = false,
  children,
  className,
}: FieldFrameProps) {
  const colors = useThemeColors();
  const surface = useSurface();
  const hasLabel = label !== undefined && label !== '';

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

  // Where the content (and so the resting label) starts.
  const contentLeft = leading ? EDGE_PADDING + FIELD_ICON_SIZE + LEADING_GAP : EDGE_PADDING;
  const restingLabelLeft = contentLeft - NOTCH_PADDING;

  const outlineTone = error
    ? 'border-destructive'
    : focused
      ? 'border-primary'
      : disabled
        ? 'border-border'
        : 'border-border-strong';
  const labelTone = error ? 'destructive' : focused ? 'primary' : 'muted';

  return (
    <View
      className={cn(
        'relative flex-row rounded-xs',
        multiline ? 'items-start' : 'items-center',
        disabled && 'opacity-60',
        className,
      )}
      style={{ minHeight: FIELD_HEIGHT }}
    >
      {/* The outline. 2px while focused, laid under the content so nothing moves. */}
      <View
        pointerEvents="none"
        className={cn('absolute inset-0 rounded-xs', focused ? 'border-2' : 'border', outlineTone)}
      />

      {leading ? (
        <View
          style={{ paddingLeft: EDGE_PADDING, paddingRight: LEADING_GAP }}
          className={multiline ? 'pt-[18px]' : undefined}
        >
          {leading}
        </View>
      ) : null}

      <View
        className={cn('flex-1 flex-row', multiline ? 'items-start' : 'items-center')}
        style={{
          paddingLeft: leading ? 0 : EDGE_PADDING,
          paddingRight: trailing ? 0 : EDGE_PADDING,
          paddingVertical: LABEL_REST_TOP,
        }}
      >
        {prefix !== undefined && floated ? (
          <Text variant="body" tone="muted" className="mr-[4px]">
            {prefix}
          </Text>
        ) : null}
        <View className="flex-1">{children}</View>
        {suffix !== undefined && floated ? (
          <Text variant="body" tone="muted" className="ml-[4px]">
            {suffix}
          </Text>
        ) : null}
      </View>

      {trailing ? (
        <View
          style={{ paddingLeft: LEADING_GAP, paddingRight: FLOATED_LEFT }}
          className={multiline ? 'pt-[18px]' : undefined}
        >
          {trailing}
        </View>
      ) : null}

      {hasLabel ? (
        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: LABEL_REST_TOP,
            left: restingLabelLeft,
            paddingHorizontal: NOTCH_PADDING,
            backgroundColor: colors[surface],
            transformOrigin: 'left top',
            transform: [
              {
                translateX: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, FLOATED_LEFT - restingLabelLeft],
                }),
              },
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
            // The asterisk is a visual marker only; screen readers get the word.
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
  );
}
