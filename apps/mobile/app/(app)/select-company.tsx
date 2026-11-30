import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { Pressable, View } from 'react-native';

import { EmptyState } from '@/components/feedback';
import { Screen } from '@/components/layout';
import { Avatar, Badge, Button, Card, Text } from '@/components/ui';
import { useLogout } from '@/features/auth';
import {
  COMPANY_ROLE_LABEL,
  useSelectCompany,
  type CompanyMembership,
} from '@/features/companies';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { useCurrentUser } from '@/store/auth-store';
import { useActiveCompanyId, useCompanies } from '@/store/company-store';

const CHECK_ICON_SIZE = 20;
const ERROR_ICON_SIZE = 18;

interface CompanyRowProps {
  membership: CompanyMembership;
  selected: boolean;
  disabled: boolean;
  divided: boolean;
  onPress: () => void;
}

/**
 * One company. Reads as a list row rather than a card grid — a person picking a
 * workplace is scanning names, and a row puts more of them on screen at once.
 */
function CompanyRow({ membership, selected, disabled, divided, onPress }: CompanyRowProps) {
  const colors = useThemeColors();

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="radio"
      accessibilityLabel={membership.company.name}
      accessibilityHint={`Opens ${membership.company.name} as ${COMPANY_ROLE_LABEL[membership.role]}`}
      accessibilityState={{ selected, checked: selected, disabled }}
      className={cn(
        'min-h-touch-min flex-row items-center gap-3 px-4 py-3',
        'active:bg-surface-secondary',
        divided && 'border-t border-border',
        disabled && 'opacity-60',
      )}
    >
      <Avatar name={membership.company.name} size="md" />

      <View className="flex-1 gap-0.5">
        <Text variant="body" weight="semibold" numberOfLines={1}>
          {membership.company.name}
        </Text>
        <Text variant="caption" tone="subtle" numberOfLines={1}>
          {membership.company.code} · {membership.username}
        </Text>
      </View>

      <Badge label={COMPANY_ROLE_LABEL[membership.role]} tone="neutral" />

      {selected ? (
        <Ionicons name="checkmark-circle" size={CHECK_ICON_SIZE} color={colors.primary} />
      ) : null}
    </Pressable>
  );
}

/**
 * Company selection.
 *
 * Reached when the user belongs to more than one company, or to none. A user
 * with exactly one never sees this screen — the session bridge selects it
 * automatically — and it stays reachable from Settings so they can switch.
 */
export default function SelectCompanyScreen() {
  const router = useRouter();
  const companies = useCompanies();
  const activeCompanyId = useActiveCompanyId();
  const select = useSelectCompany();
  const logout = useLogout();
  const colors = useThemeColors();
  const user = useCurrentUser();

  const handleSelect = (companyId: string): void => {
    select.mutate(companyId, {
      onSuccess: () => {
        // `replace`, not `push`: the selector is a gate, not a step in a
        // journey, so it must not sit under the app in the back stack.
        router.replace('/');
      },
    });
  };

  // A platform admin belongs to no company by design — their work is the
  // company list, not a company.
  if (companies.length === 0 && user?.globalRole === 'SUPER_ADMIN') {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <EmptyState
          icon="business-outline"
          title="Platform admin"
          description="You manage companies rather than working inside one."
          actionLabel="Manage companies"
          onAction={() => router.push('/platform-companies')}
        />
        <Button
          label="Sign out"
          variant="ghost"
          fullWidth
          loading={logout.isPending}
          onPress={() => logout.mutate()}
          accessibilityHint="Signs out and returns to the sign in screen"
        />
      </Screen>
    );
  }

  if (companies.length === 0) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <EmptyState
          icon="business-outline"
          title="No companies yet"
          description="Your account is not a member of any company. Ask an administrator to add you, then sign in again."
          actionLabel="Sign out"
          onAction={() => logout.mutate()}
        />
      </Screen>
    );
  }

  return (
    <Screen scroll padded edges={['top', 'bottom']}>
      <View className="flex-1 justify-center gap-8 py-10">
        <View className="gap-2">
          <Text variant="display" accessibilityRole="header">
            Choose a company
          </Text>
          <Text variant="body" tone="muted">
            You belong to {companies.length} companies. Pick the one to work in.
          </Text>
        </View>

        {select.errorMessage ? (
          <View
            accessible
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            className="flex-row items-start gap-2 rounded-md bg-destructive-subtle px-4 py-3"
          >
            <View className="pt-0.5">
              <Ionicons
                name="alert-circle-outline"
                size={ERROR_ICON_SIZE}
                color={colors.destructive}
              />
            </View>
            <Text variant="bodySm" tone="destructive" className="flex-1">
              {select.errorMessage}
            </Text>
          </View>
        ) : null}

        <Card variant="outlined" padding="none" className="overflow-hidden">
          <View accessibilityRole="radiogroup">
            {companies.map((membership, index) => (
              <CompanyRow
                key={membership.company.id}
                membership={membership}
                selected={membership.company.id === activeCompanyId}
                // One at a time: a second tap mid-switch would race the first.
                disabled={select.isPending}
                divided={index > 0}
                onPress={() => handleSelect(membership.company.id)}
              />
            ))}
          </View>
        </Card>

        <Button
          label="Sign out"
          variant="ghost"
          fullWidth
          loading={logout.isPending}
          onPress={() => logout.mutate()}
          accessibilityHint="Signs out and returns to the sign in screen"
        />
      </View>
    </Screen>
  );
}
