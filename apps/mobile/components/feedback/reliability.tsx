import Ionicons from '@expo/vector-icons/Ionicons';
import { View } from 'react-native';

import { Button, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import { EmptyState } from './empty-state';

/**
 * The vocabulary for "this data is not live".
 *
 * One file so the whole app says these four things the same way. Each one is
 * warning-toned rather than destructive on purpose: none of them is a failure.
 * Saved data is useful, an interrupted request is not a lost one, and painting
 * either red teaches people to ignore red.
 */

/* -------------------------------------------------------------------------- */
/* Stale                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Formats an epoch millisecond value as a wall clock time.
 *
 * A TIME rather than "5 minutes ago", because a relative label has to keep
 * re-rendering to stay true and a stale one is worse than useless. 10:42 is
 * still 10:42 an hour later.
 */
export function formatLastUpdated(updatedAt: number): string {
  return new Date(updatedAt).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
}

export interface StaleNoticeProps {
  /** When the shown data was fetched, or `null` if that is not known. */
  updatedAt?: number | null;
  /** Overrides the default lead-in. */
  label?: string;
  className?: string;
}

/**
 * "Offline · Last updated 10:42" — the line that stops cached data from
 * pretending to be live.
 *
 * Belongs directly above the data it describes, not in a corner: the claim is
 * about THESE rows, and a notice the user has to go looking for does not do the
 * job it exists for.
 */
export function StaleNotice({ updatedAt, label = 'Offline', className }: StaleNoticeProps) {
  const colors = useThemeColors();

  const suffix =
    updatedAt === null || updatedAt === undefined || updatedAt === 0
      ? 'Showing saved data'
      : `Last updated ${formatLastUpdated(updatedAt)}`;
  const text = `${label} · ${suffix}`;

  return (
    <View
      accessible
      accessibilityLabel={text}
      className={cn('flex-row items-center gap-1.5 py-1.5', className)}
    >
      <Ionicons name="time-outline" size={13} color={colors.warning} />
      <Text variant="caption" tone="warning" numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

/* -------------------------------------------------------------------------- */
/* Offline, with nothing cached                                               */
/* -------------------------------------------------------------------------- */

export interface OfflineEmptyStateProps {
  /** What could not be loaded, e.g. "products". Used in the sentence. */
  subject: string;
  onRetry?: () => void;
  className?: string;
}

/**
 * What to show when the app is offline and has nothing saved for this screen.
 *
 * THE POINT: never render "No products" here. Zero results and "we could not
 * ask" are different facts, and confusing them is how somebody concludes the
 * catalog is empty and starts creating duplicates of everything in it.
 */
export function OfflineEmptyState({ subject, onRetry, className }: OfflineEmptyStateProps) {
  return (
    <EmptyState
      icon="cloud-offline-outline"
      title="You're offline"
      description={`There is no saved copy of ${subject} on this device yet. Reconnect to load it.`}
      {...(onRetry === undefined ? {} : { actionLabel: 'Try again', onAction: onRetry })}
      {...(className === undefined ? {} : { className })}
    />
  );
}

/* -------------------------------------------------------------------------- */
/* Unknown mutation result                                                    */
/* -------------------------------------------------------------------------- */

export interface UnknownResultNoticeProps {
  /** The advice sentence — see `unknownResultAdvice` in `@/lib/api`. */
  advice: string;
  /** Names what was being attempted, e.g. "stock out". */
  operation?: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}

/**
 * The honest answer when a mutation's result is unknown.
 *
 * Two claims this app is not allowed to make in this situation: "it worked" and
 * "it failed". Both are guesses, and both are the kind of guess that ends with
 * somebody counting a shelf to find out which one was right. This says what is
 * actually true and what to do about it.
 */
export function UnknownResultNotice({
  advice,
  operation,
  onRetry,
  retryLabel = 'Try again',
  className,
}: UnknownResultNoticeProps) {
  const colors = useThemeColors();

  const title =
    operation === undefined
      ? "Couldn't confirm the result"
      : `Couldn't confirm the ${operation}`;

  return (
    <View
      accessibilityRole="alert"
      className={cn('gap-2 rounded-card bg-warning-subtle p-4', className)}
    >
      <View className="flex-row items-center gap-2">
        <Ionicons name="help-circle" size={16} color={colors.warning} />
        <Text variant="bodySm" weight="semibold" tone="warning">
          {title}
        </Text>
      </View>

      <Text variant="caption" tone="muted">
        {advice}
      </Text>

      {onRetry ? (
        <Button label={retryLabel} variant="outline" size="sm" onPress={onRetry} className="mt-1" />
      ) : null}
    </View>
  );
}

/* -------------------------------------------------------------------------- */
/* Refresh feedback                                                           */
/* -------------------------------------------------------------------------- */

export type NoticeTone = 'neutral' | 'warning';

export interface RefreshNoticeProps {
  message: string;
  /**
   * `neutral` for "here is what happened"; `warning` for "here is why you
   * cannot do that yet". Never destructive — neither case is a failure, and a
   * red box for an offline device teaches people to ignore red boxes.
   */
  tone?: NoticeTone;
  className?: string;
}

/**
 * A short, calm explanation attached to something the user just tried.
 *
 * Two callers, one shape: the reply to a pull-to-refresh that could not go
 * anywhere, and the reason a stock button is disabled. A refresh gesture is a
 * question and silence is not an answer to it — but neither is a 500-shaped
 * error box, which is what a generic failure path would produce for something
 * that never left the device.
 */
export function RefreshNotice({ message, tone = 'neutral', className }: RefreshNoticeProps) {
  const colors = useThemeColors();
  const warning = tone === 'warning';

  return (
    <View
      accessibilityLiveRegion="polite"
      accessible
      accessibilityLabel={message}
      className={cn(
        'flex-row items-center gap-2 rounded-card px-3 py-2',
        warning ? 'bg-warning-subtle' : 'bg-surface-secondary',
        className,
      )}
    >
      <Ionicons
        name={warning ? 'cloud-offline-outline' : 'information-circle-outline'}
        size={14}
        color={warning ? colors.warning : colors.muted}
      />
      <Text variant="caption" tone={warning ? 'warning' : 'muted'} className="flex-1">
        {message}
      </Text>
    </View>
  );
}
