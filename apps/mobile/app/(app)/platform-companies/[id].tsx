import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { View } from 'react-native';

import { EmptyState, ErrorState, LoadingState } from '@/components/feedback';
import { FormField } from '@/components/form';
import { Header, Screen } from '@/components/layout';
import { Modal } from '@/components/overlay';
import { Button, Card, Text } from '@/components/ui';
import {
  CredentialNotice,
  MemberRow,
  resetPasswordSchema,
  usePlatformCompanies,
  usePlatformCompanyMembers,
  usePlatformResetMemberPassword,
  type CompanyMember,
  type ResetPasswordValues,
} from '@/features/companies';
import { getUserMessage, normalizeError } from '@/lib/api';
import { useThemeColors } from '@/lib/theme';
import { zodResolver } from '@/lib/validation';
import { useCurrentUser } from '@/store/auth-store';

const ERROR_ICON_SIZE = 18;

function InlineError({ message }: { message: string }) {
  const colors = useThemeColors();

  return (
    <View
      accessible
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      className="flex-row items-start gap-2 rounded-md bg-destructive-subtle px-4 py-3"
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

/**
 * One company, seen from the platform: its members, and a new password for
 * any of them.
 *
 * The way out when a company's only admin is locked out, or when an account
 * also signs in to another company and so is refused to this company's own
 * admins. Deliberately narrow: roles, deactivation and removal stay with the
 * company's admins, so a password is the only thing offered here.
 *
 * SUPER_ADMIN only. The screen checks the global role to decide what to offer;
 * the server enforces `company:manage_users` whatever the app renders.
 */
export default function PlatformCompanyScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const user = useCurrentUser();
  const isPlatformAdmin = user?.globalRole === 'SUPER_ADMIN';

  // Name, code and status come from the platform list, which the screen this
  // is opened from has normally cached already.
  const companies = usePlatformCompanies(isPlatformAdmin);
  const company = companies.data?.find((candidate) => candidate.id === id);

  // Never asked for a suspended company: the server refuses its members to
  // everyone, the platform included (COMPANY_INACTIVE).
  const members = usePlatformCompanyMembers(id, isPlatformAdmin && company?.isActive === true);
  const resetPassword = usePlatformResetMemberPassword(id);

  const [selected, setSelected] = useState<CompanyMember | null>(null);
  const [passwordReset, setPasswordReset] = useState(false);

  const { control, handleSubmit, reset } = useForm<ResetPasswordValues>({
    resolver: zodResolver(resetPasswordSchema),
    mode: 'onTouched',
    defaultValues: { password: '' },
  });

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    // A deep link straight into this screen has nothing to go back to.
    router.replace('/platform-companies');
  };

  const closeMember = (): void => {
    setSelected(null);
    setPasswordReset(false);
    reset({ password: '' });
    resetPassword.reset();
  };

  const submitReset = handleSubmit((values) => {
    if (selected === null) return;
    resetPassword.mutate(
      { membershipId: selected.id, password: values.password },
      {
        onSuccess: () => {
          reset({ password: '' });
          setPasswordReset(true);
        },
      },
    );
  });

  if (!isPlatformAdmin) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <Header title="Company" onBack={goBack} />
        <EmptyState
          icon="lock-closed-outline"
          title="Not available"
          description="Only platform administrators can manage companies."
        />
      </Screen>
    );
  }

  if (company === undefined && companies.isPending) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <Header title="Company" onBack={goBack} />
        <LoadingState label="Loading company" />
      </Screen>
    );
  }

  if (company === undefined && companies.isError) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <Header title="Company" onBack={goBack} />
        <ErrorState
          title="Couldn't load this company"
          onRetry={() => {
            void companies.refetch();
          }}
        />
      </Screen>
    );
  }

  if (company === undefined) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <Header title="Company" onBack={goBack} />
        <EmptyState
          icon="business-outline"
          title="Company not found"
          description="Go back and choose a company from the list."
        />
      </Screen>
    );
  }

  if (!company.isActive) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <Header title={company.name} subtitle={company.code} onBack={goBack} />
        <EmptyState
          icon="pause-circle-outline"
          title="Company suspended"
          description="A suspended company's users can't be managed, password resets included, until the company is reactivated."
        />
      </Screen>
    );
  }

  return (
    <Screen scroll padded edges={['top', 'bottom']}>
      <Header title={company.name} subtitle={company.code} onBack={goBack} />

      <View className="gap-4 pb-6">
        {members.isPending ? <LoadingState label="Loading members" /> : null}

        {members.isError ? (
          <ErrorState
            title="Couldn't load members"
            description={getUserMessage(normalizeError(members.error))}
            onRetry={() => {
              void members.refetch();
            }}
          />
        ) : null}

        {members.data && members.data.length > 0 ? (
          <>
            <Text variant="bodySm" tone="muted">
              Choose a member to set a new password for them.
            </Text>
            <Card variant="outlined" padding="none" className="overflow-hidden">
              {members.data.map((member, index) => (
                <MemberRow
                  key={member.id}
                  member={member}
                  divided={index > 0}
                  onPress={() => setSelected(member)}
                  accessibilityHint="Sets a new password for this member"
                />
              ))}
            </Card>
          </>
        ) : null}

        {members.data && members.data.length === 0 ? (
          <EmptyState
            icon="people-outline"
            title="No members"
            description="This company has no users yet."
          />
        ) : null}
      </View>

      {/* Password only: the platform rescues a login, it does not run the company. */}
      <Modal
        visible={selected !== null}
        onClose={closeMember}
        title={selected?.user.name ?? 'Member'}
        footer={
          passwordReset ? (
            <View className="flex-row justify-end">
              <Button label="Done" onPress={closeMember} />
            </View>
          ) : (
            <View className="flex-row justify-end gap-2">
              <Button label="Cancel" variant="ghost" onPress={closeMember} />
              <Button
                label="Set password"
                loading={resetPassword.isPending}
                onPress={() => {
                  void submitReset();
                }}
              />
            </View>
          )
        }
      >
        {selected !== null && passwordReset ? (
          <View className="gap-4">
            <Text variant="bodySm" tone="muted" accessibilityLiveRegion="polite">
              Password updated. Share the new password with {selected.user.name}.
            </Text>
            {/* The notice says they can sign in; a deactivated member cannot. */}
            {selected.isActive ? null : (
              <Text variant="bodySm" tone="muted">
                Their access to this company is deactivated, so they cannot sign in until a company
                admin reactivates it.
              </Text>
            )}
            <CredentialNotice
              name={selected.user.name}
              companyCode={company.code}
              username={selected.username}
            />
          </View>
        ) : null}

        {selected !== null && !passwordReset ? (
          <View className="gap-4">
            <View className="gap-0.5">
              <Text variant="body" weight="semibold" selectable>
                {selected.username}
              </Text>
              {selected.user.email ? (
                <Text variant="bodySm" tone="muted" selectable>
                  {selected.user.email}
                </Text>
              ) : null}
            </View>

            <Text variant="bodySm" tone="muted">
              They will be signed out on every device.
            </Text>

            {resetPassword.errorMessage ? (
              <InlineError message={resetPassword.errorMessage} />
            ) : null}

            <FormField
              control={control}
              name="password"
              label="New password"
              required
              placeholder="New password"
              leftIcon="lock-closed-outline"
              secure
              textContentType="newPassword"
              autoComplete="new-password"
              returnKeyType="done"
              onSubmitEditing={() => {
                void submitReset();
              }}
            />
          </View>
        ) : null}
      </Modal>
    </Screen>
  );
}
