import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, View } from 'react-native';

import { EmptyState, ErrorState, ListSkeleton, OfflineEmptyState, RefreshNotice } from '@/components/feedback';
import { SearchInput } from '@/components/form';
import { Header, Screen } from '@/components/layout';
import { Text } from '@/components/ui';
import {
  AUDIT_ACTION_LABEL,
  AUDIT_ACTION_OPTIONS,
  AUDIT_RANGE_LABEL,
  AUDIT_RANGES,
  AUDIT_TARGET_LABEL,
  AUDIT_TARGET_OPTIONS,
  AuditRow,
  countActiveAuditFilters,
  EMPTY_AUDIT_FILTERS,
  groupAuditLogs,
  useAuditList,
  type AuditAction,
  type AuditFilters,
  type AuditLog,
  type AuditRange,
  type AuditTargetType,
} from '@/features/audit';
import { getUserMessage, normalizeError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useReliableQuery } from '@/lib/query';
import { useDebouncedValue } from '@/lib/use-debounced-value';

interface ChipProps {
  label: string;
  selected: boolean;
  onPress: () => void;
}

function Chip({ label, selected, onPress }: ChipProps) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={label}
      className={cn(
        'min-h-touch-min justify-center rounded-full border px-3 py-1.5',
        selected ? 'border-primary bg-primary-subtle' : 'border-border bg-surface',
      )}
    >
      <Text variant="caption" weight="medium" tone={selected ? 'primary' : 'muted'}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A section heading, or one event. Flattened so one FlatList renders both. */
type FeedEntry =
  | { kind: 'heading'; key: string; title: string }
  | { kind: 'log'; key: string; log: AuditLog };

/**
 * The activity log.
 *
 * ==================== WHAT THIS SCREEN IS NOT ====================
 * It is not the notification centre and it is not the movement history, and
 * keeping the three visually distinct matters more than it sounds:
 *
 *   Notifications      things addressed TO YOU, with a read state you clear
 *   Movement history   what happened to STOCK, reconcilable to a shelf
 *   Activity log       who did what, across the whole company
 *
 * A person opening this one is asking a question about PEOPLE, and the answer
 * has no read state, no unread badge and nothing to act on. So there is no
 * "mark read", no swipe action and no bell — it is a record, not an inbox.
 * ================================================================
 *
 * Navigation to it is hidden without `audit:read`, and that is a courtesy
 * rather than the protection: the API refuses the request regardless. See
 * `AuditController`.
 */
export default function AuditScreen() {
  const router = useRouter();
  const [filters, setFilters] = useState<AuditFilters>(EMPTY_AUDIT_FILTERS);
  const [showFilters, setShowFilters] = useState(false);

  // Debounced so a five-letter search is one request rather than five, and so
  // the query key stops changing between keystrokes.
  const debouncedSearch = useDebouncedValue(filters.search);
  const { logs, total, query } = useAuditList({ ...filters, search: debouncedSearch });

  const reliable = useReliableQuery({
    refetch: query.refetch,
    dataUpdatedAt: query.dataUpdatedAt,
    hasData: logs.length > 0,
  });

  /*
   * Grouped into Today / Yesterday / older, then flattened.
   *
   * The grouping preserves the server's order rather than re-sorting — a second
   * sort here could disagree with the one pagination is built on, and the
   * symptom would be rows appearing to move between pages.
   */
  const entries = useMemo<FeedEntry[]>(() => {
    const flattened: FeedEntry[] = [];
    for (const section of groupAuditLogs(logs)) {
      flattened.push({ kind: 'heading', key: `h-${section.key}`, title: section.title });
      for (const log of section.logs) {
        flattened.push({ kind: 'log', key: log.id, log });
      }
    }
    return flattened;
  }, [logs]);

  const activeFilters = countActiveAuditFilters(filters);

  const renderItem = useCallback(
    ({ item }: { item: FeedEntry }) => {
      if (item.kind === 'heading') {
        return (
          <View className="bg-background px-gutter pb-1 pt-4">
            <Text variant="caption" weight="semibold" tone="subtle" accessibilityRole="header">
              {item.title.toUpperCase()}
            </Text>
          </View>
        );
      }

      return (
        <AuditRow
          log={item.log}
          onPress={() => {
            router.push({ pathname: '/audit/[id]', params: { id: item.log.id } });
          }}
        />
      );
    },
    [router],
  );

  function setRange(range: AuditRange): void {
    setFilters((current) => ({ ...current, range }));
  }

  function toggleAction(action: AuditAction): void {
    setFilters((current) => ({
      ...current,
      action: current.action === action ? null : action,
    }));
  }

  function toggleTarget(targetType: AuditTargetType): void {
    setFilters((current) => ({
      ...current,
      targetType: current.targetType === targetType ? null : targetType,
    }));
  }

  return (
    <Screen>
      <Header
        title="Activity log"
        subtitle={total === 0 ? undefined : `${String(total)} recorded`}
        description="Who changed what in this company, and when."
        onBack={() => router.back()}
      />

      <View className="gap-2 px-gutter py-2">
        <SearchInput
          value={filters.search}
          onChangeText={(search) => {
            setFilters((current) => ({ ...current, search }));
          }}
          placeholder="Search what happened"
        />

        <View className="flex-row flex-wrap items-center gap-2">
          {AUDIT_RANGES.map((range) => (
            <Chip
              key={range}
              label={AUDIT_RANGE_LABEL[range]}
              selected={filters.range === range}
              onPress={() => {
                setRange(range);
              }}
            />
          ))}

          <Pressable
            onPress={() => {
              setShowFilters((open) => !open);
            }}
            accessibilityRole="button"
            accessibilityState={{ expanded: showFilters }}
            accessibilityLabel={
              activeFilters === 0
                ? 'More filters'
                : `More filters, ${String(activeFilters)} applied`
            }
            className="min-h-touch-min justify-center rounded-full border border-border bg-surface px-3 py-1.5"
          >
            <Text variant="caption" weight="medium" tone="muted">
              {activeFilters === 0 ? 'More filters' : `More filters · ${String(activeFilters)}`}
            </Text>
          </Pressable>
        </View>

        {showFilters ? (
          <View className="gap-2 pt-1">
            <Text variant="caption" weight="semibold" tone="subtle">
              WHAT IT AFFECTED
            </Text>
            <View className="flex-row flex-wrap gap-2">
              {AUDIT_TARGET_OPTIONS.map((target) => (
                <Chip
                  key={target}
                  label={AUDIT_TARGET_LABEL[target]}
                  selected={filters.targetType === target}
                  onPress={() => {
                    toggleTarget(target);
                  }}
                />
              ))}
            </View>

            <Text variant="caption" weight="semibold" tone="subtle" className="pt-1">
              SPECIFIC EVENTS
            </Text>
            <View className="flex-row flex-wrap gap-2">
              {AUDIT_ACTION_OPTIONS.map((action) => (
                <Chip
                  key={action}
                  label={AUDIT_ACTION_LABEL[action]}
                  selected={filters.action === action}
                  onPress={() => {
                    toggleAction(action);
                  }}
                />
              ))}
            </View>
          </View>
        ) : null}
      </View>

      {reliable.notice === null ? null : (
        <RefreshNotice message={reliable.notice} className="mx-gutter" />
      )}

      {/*
        No StaleNotice, because there is no saved data to be stale — the audit
        cache is deliberately never written to disk. See `auditKeys`.
      */}

      {/*
        ============ THE CONTROLS OUTLIVE THE RESULT ============
        Only the BODY swaps between loading, error and the feed. The search box
        and the chips stay mounted throughout, and that is not cosmetic: every
        filter change starts a new query with no cached data, so a full-screen
        spinner would make the chip a person just tapped disappear under their
        finger — and take the way to undo it with it. Section 84.
        =========================================================
      */}
      {query.isPending ? (
        <ListSkeleton label="Loading activity" variant="row" rows={7} />
      ) : query.isError && logs.length === 0 ? (
        <ErrorState
          description={getUserMessage(normalizeError(query.error))}
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : (
      <FlatList
        // The only testID in this screen. `onEndReached` is a prop no
        // accessible query can reach, and paging is worth a test — so the list
        // is addressable, and nothing else here needs to be.
        testID="audit-feed"
        data={entries}
        keyExtractor={(item) => item.key}
        renderItem={renderItem}
        contentContainerClassName={cn(entries.length === 0 && 'flex-1')}
        refreshControl={
          <RefreshControl refreshing={reliable.refreshing} onRefresh={reliable.onRefresh} />
        }
        onEndReachedThreshold={0.4}
        onEndReached={() => {
          if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
        }}
        ListEmptyComponent={
          reliable.offlineWithoutData ? (
            <OfflineEmptyState subject="activity" onRetry={reliable.onRefresh} />
          ) : (
            /*
              Two different empty states, because they mean different things and
              a person needs to know which one they are looking at: a company
              with no history yet, versus filters that exclude everything.
              Section 83.
            */
            <EmptyState
              icon={activeFilters > 0 || debouncedSearch !== '' ? 'search-outline' : 'time-outline'}
              title={
                activeFilters > 0 || debouncedSearch !== ''
                  ? 'No activity matches these filters'
                  : 'No activity yet'
              }
              description={
                activeFilters > 0 || debouncedSearch !== ''
                  ? 'Try a wider date range, or clear a filter.'
                  : 'Stock movements, catalog edits and member changes appear here as they happen.'
              }
            />
          )
        }
        ListFooterComponent={
          query.isFetchingNextPage ? (
            <View className="py-4">
              <Text variant="caption" tone="subtle" className="text-center">
                Loading more…
              </Text>
            </View>
          ) : null
        }
      />
      )}
    </Screen>
  );
}
