import { Pressable, View } from 'react-native';

import { Avatar, Badge, Text } from '@/components/ui';
import { cn } from '@/lib/cn';

import { COMPANY_ROLE_LABEL, type CompanyMember } from './types';

export interface MemberRowProps {
  member: CompanyMember;
  divided: boolean;
  onPress: () => void;
  /**
   * What a tap does, for a screen reader. Defaults to the company member
   * editor's; a screen that offers less (the platform's password reset) says so.
   */
  accessibilityHint?: string;
}

/**
 * One member of a company: name, sign-in username (and email), role, and
 * whether their access is deactivated. Shared by the company's own member
 * editor and the platform admin's view of a company, so a member reads the
 * same on both.
 */
export function MemberRow({ member, divided, onPress, accessibilityHint }: MemberRowProps) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={member.user.name}
      accessibilityHint={
        accessibilityHint ??
        `Manage ${member.user.name}, currently ${COMPANY_ROLE_LABEL[member.role]}`
      }
      className={cn(
        'min-h-touch-min flex-row items-center gap-3 px-4 py-3',
        'active:bg-surface-secondary',
        divided && 'border-t border-border',
        !member.isActive && 'opacity-60',
      )}
    >
      <Avatar name={member.user.name} size="md" />

      <View className="flex-1 gap-0.5">
        <Text variant="body" weight="semibold" numberOfLines={1}>
          {member.user.name}
        </Text>
        <Text variant="caption" tone="subtle" numberOfLines={1}>
          {member.user.email ? `${member.username} · ${member.user.email}` : member.username}
        </Text>
      </View>

      <View className="items-end gap-1">
        <Badge label={COMPANY_ROLE_LABEL[member.role]} tone="neutral" />
        {member.isActive ? null : <Badge label="Deactivated" tone="destructive" />}
      </View>
    </Pressable>
  );
}
