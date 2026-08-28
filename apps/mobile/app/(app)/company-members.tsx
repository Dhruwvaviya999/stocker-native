import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Pressable, View } from 'react-native';

import { EmptyState, ErrorState, LoadingState } from '@/components/feedback';
import { FormField } from '@/components/form';
import { Header, Screen } from '@/components/layout';
import { ConfirmDialog, Modal } from '@/components/overlay';
import { Avatar, Badge, Button, Card, Text } from '@/components/ui';
import {
  addMemberSchema,
  COMPANY_ROLE_LABEL,
  RolePicker,
  useAddCompanyMember,
  useCompanyMembers,
  useRemoveCompanyMember,
  useUpdateCompanyMember,
  type AddMemberValues,
  type CompanyMember,
  type CompanyRole,
} from '@/features/companies';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { zodResolver } from '@/lib/validation';
import { useActiveCompany, useHasPermission } from '@/store/company-store';

const ERROR_ICON_SIZE = 18;

/** Server-side permission name. Gates what this screen offers, never what it enforces. */
const MANAGE_MEMBERS = 'company:manage_users';

function InlineError({ message }: { message: string }) {
  const colors = useThemeColors();

  return (
    <View
      accessible
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      className="flex-row items-start gap-2 rounded-lg bg-destructive-subtle px-4 py-3"
    >
      <View className="pt-0.5">
        <Ionicons name="alert-circle-outline" size={ERROR_ICON_SIZE} color={colors.destructive} />
      </View>
      <Text variant="bodySm" tone="destructive" className="flex-1">
        {message}
      </Text>
    </View>
  );
}

interface MemberRowProps {
  member: CompanyMember;
  divided: boolean;
  onPress: () => void;
}

function MemberRow({ member, divided, onPress }: MemberRowProps) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={member.user.name}
      accessibilityHint={`Manage ${member.user.name}, currently ${COMPANY_ROLE_LABEL[member.role]}`}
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
          {member.user.email}
        </Text>
      </View>

      <View className="items-end gap-1">
        <Badge label={COMPANY_ROLE_LABEL[member.role]} tone="neutral" />
        {member.isActive ? null : <Badge label="Revoked" tone="destructive" />}
      </View>
    </Pressable>
  );
}

/**
 * Company member administration.
 *
 * Only reachable with `company:manage_users`, and the screen shows a refusal
 * rather than an empty list if that changes underneath — the permission set is
 * refreshed from the server, so a demotion takes effect here too.
 */
export default function CompanyMembersScreen() {
  const router = useRouter();
  const activeCompany = useActiveCompany();
  const canManage = useHasPermission(MANAGE_MEMBERS);

  const members = useCompanyMembers(canManage);
  const addMember = useAddCompanyMember();
  const updateMember = useUpdateCompanyMember();
  const removeMember = useRemoveCompanyMember();

  const [addVisible, setAddVisible] = useState(false);
  const [selected, setSelected] = useState<CompanyMember | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [draftRole, setDraftRole] = useState<CompanyRole>('STAFF');

  const { control, handleSubmit, reset } = useForm<AddMemberValues>({
    resolver: zodResolver(addMemberSchema),
    mode: 'onTouched',
    defaultValues: { email: '', role: 'STAFF' },
  });

  const openMember = (member: CompanyMember): void => {
    setDraftRole(member.role);
    setSelected(member);
  };

  const closeMember = (): void => {
    setSelected(null);
    setConfirmingRemove(false);
    updateMember.reset();
    removeMember.reset();
  };

  const submitAdd = handleSubmit((values) => {
    addMember.mutate(values, {
      onSuccess: () => {
        reset({ email: '', role: 'STAFF' });
        setAddVisible(false);
      },
    });
  });

  if (!canManage) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <Header title="Members" onBack={() => router.back()} />
        <EmptyState
          icon="lock-closed-outline"
          title="Not available"
          description="Only company administrators can manage members."
        />
      </Screen>
    );
  }

  return (
    <Screen scroll padded edges={['top', 'bottom']}>
      <Header
        title="Members"
        subtitle={activeCompany?.company.name}
        onBack={() => router.back()}
      />

      <View className="gap-4 pb-6">
        {members.isPending ? <LoadingState label="Loading members" /> : null}

        {members.isError ? (
          <ErrorState
            title="Couldn't load members"
            onRetry={() => {
              void members.refetch();
            }}
          />
        ) : null}

        {members.data && members.data.length > 0 ? (
          <Card variant="outlined" padding="none" className="overflow-hidden">
            {members.data.map((member, index) => (
              <MemberRow
                key={member.id}
                member={member}
                divided={index > 0}
                onPress={() => openMember(member)}
              />
            ))}
          </Card>
        ) : null}

        {members.data && members.data.length === 0 ? (
          <EmptyState
            icon="people-outline"
            title="No members yet"
            description="Add someone who has already registered."
          />
        ) : null}

        <Button
          label="Add member"
          leftIcon="person-add-outline"
          fullWidth
          onPress={() => setAddVisible(true)}
          accessibilityHint="Opens the form to add an existing account to this company"
        />
      </View>

      {/* --- Add member ---------------------------------------------------- */}
      <Modal
        visible={addVisible}
        onClose={() => setAddVisible(false)}
        title="Add member"
        footer={
          <View className="flex-row justify-end gap-2">
            <Button label="Cancel" variant="ghost" onPress={() => setAddVisible(false)} />
            <Button
              label="Add"
              loading={addMember.isPending}
              onPress={() => {
                void submitAdd();
              }}
            />
          </View>
        }
      >
        <View className="gap-4">
          <Text variant="bodySm" tone="muted">
            They must have registered already. Adding someone grants them access to this company
            only.
          </Text>

          {addMember.errorMessage ? <InlineError message={addMember.errorMessage} /> : null}

          <FormField
            control={control}
            name="email"
            label="Email"
            required
            placeholder="them@company.com"
            leftIcon="mail-outline"
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="emailAddress"
            autoComplete="email"
            returnKeyType="done"
          />

          {/* A `Controller` rather than watch/setValue: `watch()` returns a new
              function identity on every render, which the React Compiler
              refuses to memoise — and a bare `setValue` leaves the field
              outside form state. */}
          <Controller
            control={control}
            name="role"
            render={({ field }) => (
              <RolePicker
                value={field.value}
                onChange={field.onChange}
                disabled={addMember.isPending}
              />
            )}
          />
        </View>
      </Modal>

      {/* --- Member detail -------------------------------------------------- */}
      <Modal
        visible={selected !== null}
        onClose={closeMember}
        title={selected?.user.name ?? 'Member'}
        footer={
          <View className="flex-row justify-end gap-2">
            <Button label="Close" variant="ghost" onPress={closeMember} />
            <Button
              label="Save role"
              loading={updateMember.isPending}
              disabled={selected === null || draftRole === selected.role}
              onPress={() => {
                if (selected === null) return;
                updateMember.mutate(
                  { membershipId: selected.id, role: draftRole },
                  { onSuccess: closeMember },
                );
              }}
            />
          </View>
        }
      >
        {selected === null ? null : (
          <View className="gap-4">
            <View className="gap-0.5">
              <Text variant="bodySm" tone="muted" selectable>
                {selected.user.email}
              </Text>
            </View>

            {updateMember.errorMessage ? <InlineError message={updateMember.errorMessage} /> : null}
            {removeMember.errorMessage ? <InlineError message={removeMember.errorMessage} /> : null}

            <RolePicker
              value={draftRole}
              onChange={setDraftRole}
              disabled={updateMember.isPending}
            />

            <View className="gap-2">
              <Button
                label={selected.isActive ? 'Revoke access' : 'Restore access'}
                variant="outline"
                fullWidth
                leftIcon={selected.isActive ? 'ban-outline' : 'refresh-outline'}
                loading={updateMember.isPending}
                onPress={() =>
                  updateMember.mutate(
                    { membershipId: selected.id, isActive: !selected.isActive },
                    { onSuccess: closeMember },
                  )
                }
                accessibilityHint={
                  selected.isActive
                    ? 'Keeps the member but blocks their access to this company'
                    : 'Restores this member access to the company'
                }
              />

              <Button
                label="Remove from company"
                variant="destructive"
                fullWidth
                leftIcon="trash-outline"
                loading={removeMember.isPending}
                onPress={() => { setConfirmingRemove(true); }}
                accessibilityHint="Removes the member entirely. They can be added again later."
              />
            </View>
          </View>
        )}
      </Modal>

      {/*
        The one action here that takes something away immediately. "Revoke
        access" beside it is reversible and labelled as such, so it does not ask
        — a dialog on every button is how people learn to dismiss dialogs.
      */}
      <ConfirmDialog
        visible={confirmingRemove && selected !== null}
        title="Remove from company?"
        description={`${selected?.user.name ?? 'This member'} loses access to this company immediately. Their past activity stays in the audit trail, and they can be added again later.`}
        confirmLabel="Remove"
        cancelLabel="Keep member"
        loading={removeMember.isPending}
        onCancel={() => { setConfirmingRemove(false); }}
        onConfirm={() => {
          if (selected === null) return;
          removeMember.mutate(selected.id, { onSuccess: closeMember });
        }}
      />
    </Screen>
  );
}
