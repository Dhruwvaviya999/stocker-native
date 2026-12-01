import Ionicons from '@expo/vector-icons/Ionicons';
import { View } from 'react-native';

import { Card, Text, type IoniconName } from '@/components/ui';
import { Skeleton } from '@/components/feedback';
import { useThemeColors } from '@/lib/theme';

import { formatChange } from './format';
import type { Comparison } from './types';

const ICON_SIZE = 16;
const CHANGE_ICON_SIZE = 12;

export interface KpiCardProps {
  label: string;
  /** Already formatted. This component never decides how a number reads. */
  value: string;
  /** A second line under the value: units, a count, whatever qualifies it. */
  detail?: string;
  icon?: IoniconName;
  comparison?: Comparison;
  /**
   * Set when an INCREASE is bad — returns, write-offs.
   *
   * Direction is not morality: more sales is good and more returns is not, so
   * the caller says which way round it is rather than a shared helper guessing.
   */
  invertTone?: boolean;
  /**
   * Colours the figure itself. For a number that is a call to act — low stock —
   * not for one that merely went down; that is what `comparison` is for.
   */
  tone?: 'default' | 'warning' | 'destructive';
  onPress?: () => void;
}

/**
 * One headline figure.
 *
 * DELIBERATELY PLAIN. A KPI card's job is to be read in about a second from
 * across a counter, which means one large number, one label, and nothing
 * competing with them. No gradient, no sparkline behind the text, no coloured
 * background — the number is the content and everything else is furniture.
 *
 * THE COMPARISON IS OPTIONAL AND HONEST. When there is no previous-period
 * baseline it says so in words rather than inventing a percentage; see
 * `formatChange`.
 */
export function KpiCard({
  label,
  value,
  detail,
  icon,
  comparison,
  invertTone = false,
  tone = 'default',
  onPress,
}: KpiCardProps) {
  const colors = useThemeColors();
  const change = comparison === undefined ? null : formatChange(comparison, invertTone);

  const changeColor =
    change === null
      ? colors.subtle
      : change.tone === 'success'
        ? colors.success
        : change.tone === 'destructive'
          ? colors.destructive
          : colors.subtle;

  const iconColor = tone === 'default' ? colors.subtle : colors[tone];

  // Everything the card shows, in the order it shows it. Without the detail a
  // screen reader says "Low stock alerts: —" and never why there is no figure.
  const accessibilityLabel = [`${label}: ${value}`, detail, change?.text]
    .filter((part) => part !== undefined && part !== '')
    .join(', ');

  return (
    <Card
      padding="md"
      variant="elevated"
      // `min-w` is what makes the grid two columns: `flex-1` alone has a zero
      // basis, so every card would squeeze onto a single row.
      className="min-w-[46%] flex-1 gap-2"
      // Without onPress, Card is a plain View: VoiceOver ignores its label, and
      // TalkBack reads it and then every line again. `accessible` makes it one element.
      {...(onPress === undefined ? { accessible: true } : { onPress })}
      accessibilityLabel={accessibilityLabel}
    >
      <View className="flex-row items-center gap-1.5">
        {icon === undefined ? null : <Ionicons name={icon} size={ICON_SIZE} color={iconColor} />}
        <Text variant="caption" tone="muted" weight="medium" numberOfLines={1} className="flex-1">
          {label}
        </Text>
        {onPress === undefined ? null : (
          <Ionicons name="chevron-forward" size={CHANGE_ICON_SIZE} color={colors.subtle} />
        )}
      </View>

      <Text
        variant="title"
        weight="bold"
        numberOfLines={1}
        adjustsFontSizeToFit
        tone={tone === 'default' ? 'default' : tone}
      >
        {value}
      </Text>

      {detail === undefined ? null : (
        <Text variant="caption" tone="subtle" numberOfLines={1}>
          {detail}
        </Text>
      )}

      {change === null ? null : (
        <View className="flex-row items-center gap-1">
          {change.direction === null ? null : (
            <Ionicons
              name={change.direction === 'up' ? 'arrow-up' : 'arrow-down'}
              size={CHANGE_ICON_SIZE}
              color={changeColor}
            />
          )}
          {/* A semantic tone, not a raw colour — the design system owns what
              "success" looks like in each theme. The icon beside it still needs
              a resolved value, because `Ionicons` takes no className. */}
          <Text
            variant="caption"
            weight="medium"
            numberOfLines={1}
            className="flex-1"
            tone={change.tone === 'muted' ? 'subtle' : change.tone}
          >
            {change.text}
          </Text>
        </View>
      )}
    </Card>
  );
}

/** The card's shape while it loads, so the grid does not jump when data lands. */
export function KpiCardSkeleton() {
  return (
    <Card padding="md" variant="elevated" className="min-w-[46%] flex-1 gap-2">
      <Skeleton className="h-3 w-16" />
      <Skeleton className="h-6 w-24" />
      <Skeleton className="h-3 w-20" />
    </Card>
  );
}

/**
 * A two-column grid of cards.
 *
 * Two, not three: a KPI is a number somebody reads at a glance, and three across
 * a phone leaves each one too narrow for a figure in lakhs.
 */
export function KpiGrid({ children }: { children: React.ReactNode }) {
  return <View className="flex-row flex-wrap gap-3">{children}</View>;
}
