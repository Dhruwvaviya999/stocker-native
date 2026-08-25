import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';

import { EmptyState, LoadingState } from '@/components/feedback';
import { Card, Text, type IoniconName } from '@/components/ui';

import { getReportErrorMessage } from './reports-errors';

export interface ReportSectionProps {
  title: string;
  /** A short line under the title. Often the definition of what is being shown. */
  subtitle?: string;
  /** Rendered on the right of the heading — a link, a toggle. */
  action?: ReactNode;

  isPending: boolean;
  isError: boolean;
  error?: unknown;
  onRetry?: () => void;

  /** True when the query succeeded and there is genuinely nothing to show. */
  isEmpty?: boolean;
  emptyIcon?: IoniconName;
  emptyTitle?: string;
  emptyDescription?: string;

  children: ReactNode;
}

/**
 * One block of a report, with its own loading, error and empty states.
 *
 * SECTION-LEVEL RATHER THAN SCREEN-LEVEL, and that is the whole reason this
 * exists. A dashboard runs several independent queries; if one fails, blanking
 * the screen throws away four working sections to report one broken one. Here,
 * the sales chart can say "unavailable, try again" while the stock summary
 * beside it renders normally — which is both more useful and more honest about
 * what actually went wrong.
 *
 * THE EMPTY STATE IS A REAL ANSWER, NOT A FALLBACK. A period with no sales is
 * not an error and must not look like one; it also must not render an empty
 * chart with meaningless axes, which reads as a broken component rather than a
 * quiet fortnight. It says what happened and what would make something appear.
 */
export function ReportSection({
  title,
  subtitle,
  action,
  isPending,
  isError,
  error,
  onRetry,
  isEmpty = false,
  emptyIcon,
  emptyTitle,
  emptyDescription,
  children,
}: ReportSectionProps) {
  return (
    <View className="gap-3">
      <View className="flex-row items-end justify-between gap-3">
        <View className="flex-1 gap-0.5">
          <Text variant="label" tone="muted" weight="semibold" className="uppercase">
            {title}
          </Text>
          {subtitle === undefined ? null : (
            <Text variant="caption" tone="subtle">
              {subtitle}
            </Text>
          )}
        </View>
        {action}
      </View>

      {isPending ? (
        <Card padding="lg">
          <LoadingState label={`Loading ${title.toLowerCase()}`} size="sm" />
        </Card>
      ) : isError ? (
        <Card padding="md" className="gap-2">
          <Text variant="bodySm" tone="destructive" weight="medium">
            {title} unavailable
          </Text>
          <Text variant="caption" tone="muted">
            {getReportErrorMessage(error)}
          </Text>
          {onRetry === undefined ? null : (
            <Pressable
              onPress={onRetry}
              accessibilityRole="button"
              accessibilityLabel={`Retry ${title.toLowerCase()}`}
              className="min-h-touch-min justify-center active:opacity-60"
            >
              <Text variant="bodySm" tone="primary" weight="medium">
                Try again
              </Text>
            </Pressable>
          )}
        </Card>
      ) : isEmpty ? (
        <Card padding="lg">
          <EmptyState
            {...(emptyIcon === undefined ? {} : { icon: emptyIcon })}
            title={emptyTitle ?? 'Nothing to show yet'}
            {...(emptyDescription === undefined ? {} : { description: emptyDescription })}
          />
        </Card>
      ) : (
        children
      )}
    </View>
  );
}
