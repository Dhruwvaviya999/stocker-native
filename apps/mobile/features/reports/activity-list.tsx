import Ionicons from '@expo/vector-icons/Ionicons';
import { memo } from 'react';
import { Pressable, View } from 'react-native';

import { Card, Divider, Text, type IoniconName } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import { formatSigned } from './format';
import type { ActivityEntry, ActivityType } from './types';

const ICON_SIZE = 16;
const DOT_SIZE = 30;

/**
 * An icon per event kind, from the same set the rest of the app uses.
 *
 * Both transfer legs and both manual directions collapse onto shared glyphs on
 * purpose: the row's own text says which way, and seven distinct icons in one
 * scrolling column is noise rather than information.
 */
const ACTIVITY_ICON: Readonly<Record<ActivityType, IoniconName>> = {
  SALE_FULFILLED: 'bag-check-outline',
  SALE_RETURNED: 'return-down-back-outline',
  PURCHASE_RECEIVED: 'download-outline',
  STOCK_ADJUSTED: 'construct-outline',
  STOCK_TRANSFERRED: 'swap-horizontal-outline',
  STOCK_IN: 'arrow-down-outline',
  STOCK_OUT: 'arrow-up-outline',
};

/** Just the time — the date is carried by the day heading or the period. */
function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export interface ActivityListProps {
  entries: readonly ActivityEntry[];
  /** Called only for entries that have somewhere to go. */
  onOpen?: (entry: ActivityEntry) => void;
  /** Shows the date on each row, for a feed spanning more than one day. */
  showDates?: boolean;
}

function ActivityRow({
  entry,
  onOpen,
  showDates,
}: {
  entry: ActivityEntry;
  onOpen?: (entry: ActivityEntry) => void;
  showDates: boolean;
}) {
  const colors = useThemeColors();

  // Movement direction is the only colour here, and only where it means
  // something: goods leaving is not a bad thing, so this is deliberately not a
  // success/failure palette — it is just in and out.
  const unitsTone =
    entry.units === null || entry.units === 0
      ? ('subtle' as const)
      : entry.units > 0
        ? ('success' as const)
        : ('muted' as const);

  const canOpen = onOpen !== undefined && entry.referenceId !== null;
  const timestamp = showDates
    ? `${new Date(entry.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} · ${formatTime(entry.at)}`
    : formatTime(entry.at);

  const body = (
    <View className="min-h-touch-min flex-row items-start gap-3 px-4 py-3">
      <View
        style={{ width: DOT_SIZE, height: DOT_SIZE }}
        className="items-center justify-center rounded-full bg-surface-secondary"
      >
        <Ionicons name={ACTIVITY_ICON[entry.type]} size={ICON_SIZE} color={colors.muted} />
      </View>

      <View className="flex-1 gap-0.5">
        <Text variant="bodySm" weight="medium" numberOfLines={1}>
          {entry.title}
        </Text>
        <Text variant="caption" tone="subtle" numberOfLines={2}>
          {entry.description}
        </Text>
        <Text variant="caption" tone="subtle" numberOfLines={1}>
          {timestamp}
          {entry.performedBy === null ? '' : ` · ${entry.performedBy.name}`}
        </Text>
      </View>

      {entry.units === null ? null : (
        <Text variant="bodySm" weight="semibold" tone={unitsTone}>
          {formatSigned(entry.units)}
        </Text>
      )}
    </View>
  );

  if (!canOpen) return body;

  return (
    <Pressable
      onPress={() => onOpen(entry)}
      accessibilityRole="button"
      accessibilityLabel={`${entry.title}. ${entry.description}`}
      accessibilityHint="Opens the related record"
      className={cn('active:bg-surface-secondary')}
    >
      {body}
    </Pressable>
  );
}

const Row = memo(ActivityRow);

/**
 * A compact timeline of what happened.
 *
 * ONE ROW PER EVENT, not per database document. A three-line sale is one row,
 * not four — the server does that collapsing, and this renders what it sends.
 *
 * Rows navigate only where a route already exists. A sale opens its sale and a
 * delivery opens its purchase order; a bare ledger entry has no screen of its
 * own, so its row carries a null reference and is plainly not a button.
 */
export function ActivityList({ entries, onOpen, showDates = false }: ActivityListProps) {
  return (
    <Card padding="none">
      {entries.map((entry, index) => (
        <View key={entry.id}>
          {index === 0 ? null : <Divider />}
          <Row
            entry={entry}
            showDates={showDates}
            {...(onOpen === undefined ? {} : { onOpen })}
          />
        </View>
      ))}
    </Card>
  );
}
