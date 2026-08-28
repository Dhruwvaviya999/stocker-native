import Ionicons from '@expo/vector-icons/Ionicons';
import { memo } from 'react';
import { Pressable, View } from 'react-native';

import { Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import {
  auditActionLabel,
  auditActorLabel,
  auditActorRoleLabel,
  auditIcon,
  auditTone,
  formatAuditTime,
} from './audit-display';
import type { AuditLog } from './types';

const ICON_SIZE = 20;

export interface AuditRowProps {
  log: AuditLog;
  onPress?: () => void;
}

/**
 * One event in the activity feed.
 *
 * ============ THREE LINES, IN THIS ORDER ============
 *   what happened      the action, as a heading
 *   what it was about  the summary the server wrote
 *   who and when       attribution
 *
 * That is the order the questions get asked in. A reader scanning for something
 * unusual reads the first line of every row and stops at one; only then do they
 * care who did it.
 *
 * The colour comes from the ACTION's consequence, not its domain — see
 * `auditTone`. Nothing here is colour-only: the action label says in words what
 * the tint says at a glance, which is what makes the row readable to somebody
 * who cannot distinguish the tints.
 * ====================================================
 */
function AuditRowComponent({ log, onPress }: AuditRowProps) {
  const colors = useThemeColors();
  const tone = auditTone(log.action);

  const ink =
    tone === 'destructive' ? colors.destructive : tone === 'warning' ? colors.warning : colors.muted;
  const textTone = tone === 'destructive' ? 'destructive' : tone === 'warning' ? 'warning' : 'default';

  const actor = auditActorLabel(log.actor);
  const role = auditActorRoleLabel(log.actor);
  const time = formatAuditTime(log.createdAt);

  const body = (
    <View className="flex-row items-start gap-3 px-gutter py-3">
      <View className="mt-0.5">
        <Ionicons name={auditIcon(log.action)} size={ICON_SIZE} color={ink} />
      </View>

      <View className="flex-1 gap-0.5">
        <Text variant="body" weight="medium" tone={textTone}>
          {auditActionLabel(log.action)}
        </Text>

        <Text variant="bodySm" tone="muted" numberOfLines={2}>
          {log.summary}
        </Text>

        <Text variant="caption" tone="subtle">
          {role === null ? `${actor} · ${time}` : `${actor} · ${role} · ${time}`}
        </Text>
      </View>

      {onPress === undefined ? null : (
        <Ionicons name="chevron-forward" size={ICON_SIZE} color={colors.subtle} />
      )}
    </View>
  );

  if (onPress === undefined) return body;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      /*
       * The whole event in one label, because a screen reader announcing
       * "button" over three separate text nodes makes a feed unusable. Read in
       * the same order the eye takes it: what, about what, by whom, when.
       */
      accessibilityLabel={`${auditActionLabel(log.action)}. ${log.summary}. ${actor}, ${time}`}
      className={cn('min-h-touch-min active:bg-surface-subtle')}
    >
      {body}
    </Pressable>
  );
}

export const AuditRow = memo(AuditRowComponent);
