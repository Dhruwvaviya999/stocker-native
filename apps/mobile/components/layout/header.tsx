import Ionicons from '@expo/vector-icons/Ionicons';
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Pressable, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

export interface HeaderProps {
  title: string;
  subtitle?: string;
  /**
   * One plain sentence saying what this screen is for and what to do on it.
   *
   * Full width, under the title row rather than beside it: the row is shared
   * with the back button and actions, and a sentence squeezed into what is left
   * of it would wrap after three words.
   */
  description?: string;
  onBack?: () => void;
  right?: ReactNode;
  large?: boolean;
  className?: string;
}

/** In-screen header — expo-router's native header is disabled app-wide. */
export function Header({
  title,
  subtitle,
  description,
  onBack,
  right,
  large = false,
  className,
}: HeaderProps) {
  const colors = useThemeColors();

  // Large headers float on the page; compact ones need a separating hairline.
  const frame = large ? 'pb-4 pt-2' : 'border-b border-border py-3';

  const row = (
    <>
      {onBack ? (
        <Pressable
          onPress={onBack}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          // Negative margin pulls the 44pt target back so the glyph, not the
          // target's edge, lines up with the page gutter.
          className="-ml-2 h-touch-min w-touch-min items-center justify-center rounded-full active:bg-surface-secondary"
        >
          <Ionicons name="chevron-back" size={24} color={colors.foreground} />
        </Pressable>
      ) : null}

      <View className="flex-1">
        <Text
          variant={large ? 'display' : 'title'}
          accessibilityRole="header"
          numberOfLines={large ? 2 : 1}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text variant="bodySm" tone="muted" numberOfLines={2} className="mt-0.5">
            {subtitle}
          </Text>
        ) : null}
      </View>

      {right ? <View className="shrink-0 flex-row items-center gap-2">{right}</View> : null}
    </>
  );

  if (!description) {
    return (
      <View className={cn('min-h-touch-min flex-row items-center gap-3', frame, className)}>
        {row}
      </View>
    );
  }

  return (
    <View className={cn(frame, className)}>
      <View className="min-h-touch-min flex-row items-center gap-3">{row}</View>
      <Text variant="bodySm" tone="subtle" numberOfLines={2} className="mt-2">
        {description}
      </Text>
    </View>
  );
}
