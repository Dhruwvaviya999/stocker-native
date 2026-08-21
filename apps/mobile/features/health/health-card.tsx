import type { ReactNode } from 'react';
import { View } from 'react-native';

import { ErrorState, LoadingState } from '@/components/feedback';
import { Badge, Card, Divider, Text } from '@/components/ui';
import { getUserMessage, normalizeError } from '@/lib/api';
import { cn } from '@/lib/cn';

import { useHealth } from './use-health';

export interface HealthCardProps {
  className?: string;
}

const pad = (value: number): string => String(value).padStart(2, '0');

/** `1h 12m 03s`. Units are padded once they follow a larger one so the value stops jittering. */
export function formatUptime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;

  if (hours > 0) return `${hours}h ${pad(minutes)}m ${pad(secs)}s`;
  if (minutes > 0) return `${minutes}m ${pad(secs)}s`;
  return `${secs}s`;
}

/** Formatted by hand rather than via `toLocaleTimeString` so it does not depend on Intl. */
function formatCheckedAt(timestamp: number): string {
  const at = new Date(timestamp);
  return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
}

interface DetailRowProps {
  label: string;
  children: ReactNode;
}

function DetailRow({ label, children }: DetailRowProps) {
  return (
    <View className="flex-row items-center justify-between gap-4">
      <Text variant="bodySm" tone="muted">
        {label}
      </Text>
      <View className="shrink items-end">{children}</View>
    </View>
  );
}

/**
 * The live mobile -> API integration. Renders the query's three states directly
 * rather than through a wrapper, because each one wants a different layout.
 */
export function HealthCard({ className }: HealthCardProps) {
  const query = useHealth();
  const { data } = query;

  // Keyed off `data` rather than the status flags: a background refetch that
  // fails should keep showing the last good reading instead of an error.
  if (data === undefined) {
    if (query.error) {
      return (
        <Card variant="outlined" padding="lg" className={className}>
          <ErrorState
            title="API unreachable"
            // `normalizeError` is a no-op for the ApiError the client already
            // throws; it also catches the zod parse failure, which is not one.
            description={getUserMessage(normalizeError(query.error))}
            retryLabel="Try again"
            onRetry={() => {
              void query.refetch();
            }}
          />
        </Card>
      );
    }

    return (
      <Card variant="outlined" padding="lg" className={className}>
        <LoadingState label="Checking API health" />
      </Card>
    );
  }

  const { database } = data;
  const online = data.status === 'ok';
  const connected = database.status === 'connected';

  return (
    <Card variant="outlined" padding="lg" className={cn('gap-4', className)}>
      <View className="flex-row items-start justify-between gap-4">
        <View className="flex-1 gap-1">
          <Text variant="heading">API health</Text>
          <Text variant="bodySm" tone="muted">
            {data.message}
          </Text>
        </View>
        <Badge label={online ? 'Operational' : 'Degraded'} tone={online ? 'success' : 'warning'} />
      </View>

      <Divider />

      <View className="gap-3">
        <DetailRow label="Database">
          <Badge
            size="sm"
            label={connected ? 'Connected' : 'Disconnected'}
            tone={connected ? 'success' : 'destructive'}
          />
        </DetailRow>
        {database.name ? (
          <DetailRow label="Database name">
            <Text variant="bodySm" weight="medium">
              {database.name}
            </Text>
          </DetailRow>
        ) : null}
        <DetailRow label="Environment">
          <Text variant="bodySm" weight="medium">
            {data.environment}
          </Text>
        </DetailRow>
        <DetailRow label="Version">
          <Text variant="bodySm" weight="medium">
            {data.version}
          </Text>
        </DetailRow>
        <DetailRow label="Uptime">
          <Text variant="bodySm" weight="medium">
            {formatUptime(data.uptime)}
          </Text>
        </DetailRow>
      </View>

      <Text variant="caption" tone="subtle">
        {query.isFetching ? 'Checking...' : `Last checked ${formatCheckedAt(query.dataUpdatedAt)}`}
      </Text>
    </Card>
  );
}
