import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, View } from 'react-native';

import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import { Pressable } from './pressable';

/*
 * Material 3 switch geometry, in px so it is exact on native too.
 * The handle is drawn at 28 and scaled: 16 off, 24 on, 28 while pressed.
 */
const TRACK_WIDTH = 52;
const TRACK_HEIGHT = 32;
const OUTLINE = 2;
const HANDLE_BOX = 28;
const HANDLE_OFF = 16;
const HANDLE_ON = 24;
/** The handle's centre is 16 from the near end of the track, off or on. */
const HANDLE_TRAVEL = TRACK_WIDTH - TRACK_HEIGHT;
const HANDLE_INSET = (TRACK_HEIGHT - HANDLE_BOX) / 2;
const ICON_SIZE = 16;
/** M3 motion: short and decelerating. */
const MOVE_MS = 150;
/** 32px tall; 6px of slop above and below reaches the 44pt touch target. */
const HIT_SLOP = { top: 6, bottom: 6, left: 4, right: 4 };

export interface SwitchTrackProps {
  value: boolean;
  pressed?: boolean;
  disabled?: boolean;
}

/**
 * The switch as drawn, with no touch handling: for a row that is itself the
 * control (`ToggleRow`).
 *
 * Off: an outlined track and a small handle in the outline colour. On: a
 * primary track and a larger handle carrying a check. The handle grows while
 * pressed. Shape and the check carry the state, not colour alone.
 */
export function SwitchTrack({ value, pressed = false, disabled = false }: SwitchTrackProps) {
  const colors = useThemeColors();
  const [position] = useState(() => new Animated.Value(value ? 1 : 0));
  const diameter = pressed ? HANDLE_BOX : value ? HANDLE_ON : HANDLE_OFF;
  const [size] = useState(() => new Animated.Value(diameter / HANDLE_BOX));

  useEffect(() => {
    let cancelled = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduceMotion) => {
      if (cancelled) return;
      const timing = { duration: reduceMotion ? 0 : MOVE_MS, easing: Easing.out(Easing.cubic) };
      Animated.parallel([
        Animated.timing(position, { toValue: value ? 1 : 0, useNativeDriver: true, ...timing }),
        Animated.timing(size, { toValue: diameter / HANDLE_BOX, useNativeDriver: true, ...timing }),
      ]).start();
    });
    return () => {
      cancelled = true;
    };
  }, [value, diameter, position, size]);

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      className={cn(
        'rounded-full',
        value ? 'bg-primary' : 'bg-surface-secondary',
        disabled && 'opacity-40',
      )}
      style={{ width: TRACK_WIDTH, height: TRACK_HEIGHT }}
    >
      {value ? null : (
        <View
          className="absolute inset-0 rounded-full border-border-strong"
          style={{ borderWidth: OUTLINE }}
        />
      )}

      <Animated.View
        className={cn(
          'absolute items-center justify-center rounded-full',
          value ? 'bg-primary-foreground' : 'bg-border-strong',
        )}
        style={{
          top: HANDLE_INSET,
          left: HANDLE_INSET,
          width: HANDLE_BOX,
          height: HANDLE_BOX,
          transform: [
            {
              translateX: position.interpolate({
                inputRange: [0, 1],
                outputRange: [0, HANDLE_TRAVEL],
              }),
            },
            { scale: size },
          ],
        }}
      >
        {value ? (
          <Ionicons name="checkmark" size={ICON_SIZE} color={colors.primarySubtleForeground} />
        ) : null}
      </Animated.View>
    </View>
  );
}

export interface SwitchProps {
  value: boolean;
  onValueChange: (value: boolean) => void;
  accessibilityLabel: string;
  accessibilityHint?: string;
  disabled?: boolean;
}

/** The Material 3 switch on its own. Inside a labelled row, use `ToggleRow`. */
export function Switch({
  value,
  onValueChange,
  accessibilityLabel,
  accessibilityHint,
  disabled = false,
}: SwitchProps) {
  const [pressed, setPressed] = useState(false);

  return (
    <Pressable
      onPress={() => onValueChange(!value)}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      disabled={disabled}
      hitSlop={HIT_SLOP}
      ripple="none"
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ checked: value, disabled }}
    >
      <SwitchTrack value={value} pressed={pressed} disabled={disabled} />
    </Pressable>
  );
}
