import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, View } from 'react-native';

import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

export interface SkeletonProps {
  className?: string;
}

/** Deliberately slower than the interaction `duration` tokens — a pulse is ambient, not feedback. */
const PULSE_DURATION = 700;
const PULSE_MIN_OPACITY = 0.45;

export function Skeleton({ className }: SkeletonProps) {
  const colors = useThemeColors();
  // Lazy state, not a ref: the value must survive re-renders, but reading
  // `ref.current` during render is unsafe under the React Compiler.
  const [opacity] = useState(() => new Animated.Value(1));
  // `null` until the platform answers, so the pulse never starts and then stops.
  const [reduceMotion, setReduceMotion] = useState<boolean | null>(null);

  useEffect(() => {
    let mounted = true;

    AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (mounted) setReduceMotion(enabled);
    });

    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled) => {
      setReduceMotion(enabled);
    });

    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (reduceMotion !== false) return;

    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: PULSE_MIN_OPACITY,
          duration: PULSE_DURATION,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: PULSE_DURATION,
          useNativeDriver: true,
        }),
      ]),
    );

    pulse.start();

    return () => {
      pulse.stop();
      opacity.setValue(1);
    };
  }, [opacity, reduceMotion]);

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className={cn('overflow-hidden rounded-md', className)}
    >
      {/*
        NativeWind registers no interop for `Animated.*`, so className would be
        dropped there. The caller still sizes the block through the outer View;
        this fill just carries the surface colour and the animated opacity.
      */}
      <Animated.View style={{ flex: 1, opacity, backgroundColor: colors.surfaceSecondary }} />
    </View>
  );
}
