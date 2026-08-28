import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { View } from 'react-native';

import { ErrorState, LoadingState } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { Badge, Card, Divider, Text } from '@/components/ui';
import {
  auditActionLabel,
  auditActorLabel,
  auditActorRoleLabel,
  auditDetailRows,
  auditIcon,
  auditTone,
  AUDIT_TARGET_LABEL,
  formatAuditTimestamp,
  useAuditLog,
} from '@/features/audit';
import { getUserMessage, normalizeError } from '@/lib/api';
import { useThemeColors } from '@/lib/theme';

const ICON_SIZE = 24;

interface DetailRowProps {
  label: string;
  value: string;
  mono?: boolean;
}

function DetailRow({ label, value, mono = false }: DetailRowProps) {
  return (
    <View
      className="flex-row items-start justify-between gap-4 py-2"
      // One label per row for a screen reader, rather than two loose text nodes
      // it would announce as an unexplained pair.
      accessibilityLabel={`${label}: ${value}`}
    >
      <Text variant="bodySm" tone="muted">
        {label}
      </Text>
      <Text
        variant="bodySm"
        weight="medium"
        className={mono ? 'flex-1 text-right font-mono' : 'flex-1 text-right'}
      >
        {value}
      </Text>
    </View>
  );
}

/**
 * One audit event, in full.
 *
 * ==================== WHAT IS SHOWN, AND WHAT IS NOT ====================
 * Everything on this screen was deliberately stored: the action, the summary
 * the server wrote, the actor snapshot, the target, the request id, and the
 * metadata keys this app has labels for. Section 45.
 *
 * Nothing walks an arbitrary object tree onto the display. A metadata key the
 * app does not recognise is not shown at all — see `auditDetailRows` — because
 * rendering raw server keys would put whatever a later phase decides to store
 * in front of whoever opens this, including something nobody meant to publish.
 *
 * There is no edit control and no delete control, and their absence is the
 * feature. An action recorded in error is answered by the corrective operation,
 * which writes its own record.
 * =======================================================================
 *
 * DEEP LINKING: this route takes an id straight from the URL, and the server
 * decides whether the caller may see it. A record from another company answers
 * 404 — not 403, which would confirm the id exists — and that is what the error
 * state below renders. The client does not, and cannot, make that decision.
 */
export default function AuditDetailScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const colors = useThemeColors();

  const query = useAuditLog(params.id);

  if (query.isPending) {
    return (
      <Screen>
        <Header title="Activity" onBack={() => router.back()} />
        <LoadingState label="Loading event" />
      </Screen>
    );
  }

  if (query.isError) {
    return (
      <Screen>
        <Header title="Activity" onBack={() => router.back()} />
        <ErrorState
          description={getUserMessage(normalizeError(query.error))}
          onRetry={() => {
            void query.refetch();
          }}
        />
      </Screen>
    );
  }

  const log = query.data;
  const tone = auditTone(log.action);
  const ink =
    tone === 'destructive' ? colors.destructive : tone === 'warning' ? colors.warning : colors.muted;
  const badgeTone = tone === 'destructive' ? 'destructive' : tone === 'warning' ? 'warning' : 'neutral';

  const rows = auditDetailRows(log);
  const role = auditActorRoleLabel(log.actor);

  return (
    <Screen scroll>
      <Header title="Activity" onBack={() => router.back()} />

      <View className="gap-4 py-4">
        <Card padding="lg" className="items-center gap-2">
          <Ionicons name={auditIcon(log.action)} size={ICON_SIZE} color={ink} />
          <Text variant="heading" weight="semibold" className="text-center">
            {auditActionLabel(log.action)}
          </Text>
          <Text variant="body" tone="muted" className="text-center">
            {log.summary}
          </Text>
          <Badge label={AUDIT_TARGET_LABEL[log.targetType]} tone={badgeTone} size="sm" />
        </Card>

        <Card padding="lg" className="gap-1">
          <Text variant="caption" weight="semibold" tone="subtle">
            WHO AND WHEN
          </Text>
          <Divider className="my-1" />

          <DetailRow label="Performed by" value={auditActorLabel(log.actor)} />
          {/*
            The role AS IT WAS. A demotion tomorrow must not rewrite what
            authority this action was taken under today — see `AuditLog.actorRole`.
          */}
          {role === null ? null : <DetailRow label="Role at the time" value={role} />}
          <DetailRow label="When" value={formatAuditTimestamp(log.createdAt)} />
        </Card>

        {rows.length === 0 ? null : (
          <Card padding="lg" className="gap-1">
            <Text variant="caption" weight="semibold" tone="subtle">
              DETAILS
            </Text>
            <Divider className="my-1" />
            {rows.map((row) => (
              <DetailRow key={row.key} label={row.label} value={row.value} />
            ))}
          </Card>
        )}

        <Card padding="lg" className="gap-1">
          <Text variant="caption" weight="semibold" tone="subtle">
            REFERENCE
          </Text>
          <Divider className="my-1" />

          <DetailRow label="Affected" value={AUDIT_TARGET_LABEL[log.targetType]} />
          {log.targetId === null ? null : (
            <DetailRow label="Record id" value={log.targetId} mono />
          )}
          {/*
            Published rather than hidden. It identifies nothing on its own, and
            it is the entire point of recording it: somebody reads it off this
            screen and searches the API logs for the same string.
          */}
          {log.requestId === null ? null : (
            <DetailRow label="Request id" value={log.requestId} mono />
          )}
          <DetailRow label="Event id" value={log.id} mono />
        </Card>

        <Text variant="caption" tone="subtle" className="px-gutter text-center">
          Activity records cannot be edited or removed. A mistake is corrected by the operation that
          puts it right, which is recorded here too.
        </Text>
      </View>
    </Screen>
  );
}
