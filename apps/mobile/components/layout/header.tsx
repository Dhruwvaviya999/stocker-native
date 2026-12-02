import Ionicons from '@expo/vector-icons/Ionicons';
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Pressable, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

export interface HeaderProps {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  right?: ReactNode;
  large?: boolean;
  className?: string;
}

/**
 * In-screen header — expo-router's native header is disabled app-wide.
 *
 * A heading, with an optional short subtitle such as a count. No explanatory
 * sentence under it — the heading says it.
 */
export function Header({ title, subtitle, onBack, right, large = false, className }: HeaderProps) {
  const colors = useThemeColors();

  return (
    <View
      className={cn(
        'min-h-touch-min flex-row items-center gap-3',
        // M3 top app bar: no divider. Spacing, not a hairline, separates it
        // from what follows, so a search bar below never touches a line.
        large ? 'pb-4 pt-2' : 'py-3',
        className,
      )}
    >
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
    </View>
  );
}
