import Ionicons from '@expo/vector-icons/Ionicons';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';

import { Header, Screen } from '@/components/layout';
import { Avatar, Badge, Button, Card, Text } from '@/components/ui';
import { useLogout, type AuthUser } from '@/features/auth';
import { COMPANY_ROLE_LABEL, type CompanyMembership } from '@/features/companies';
import { cn } from '@/lib/cn';
import { env } from '@/lib/env';
import { useTheme, useThemeColors, type ThemeMode } from '@/lib/theme';
import { useCurrentUser } from '@/store/auth-store';
import { useActiveCompany, useCompanies, useHasPermission } from '@/store/company-store';

const THEME_OPTIONS: readonly { mode: ThemeMode; label: string; description: string }[] = [
  { mode: 'light', label: 'Light', description: 'Always use the light palette' },
  { mode: 'dark', label: 'Dark', description: 'Always use the dark palette' },
  { mode: 'system', label: 'System', description: 'Follow the device appearance setting' },
];

/** Server-side permission names. These gate what is OFFERED, never what is allowed. */
const UPDATE_COMPANY = 'company:update';
const MANAGE_MEMBERS = 'company:manage_users';
const READ_CATEGORIES = 'category:read';
const READ_AUDIT = 'audit:read';

const CHEVRON_SIZE = 18;

interface SectionProps {
  title: string;
  footnote?: string;
  children: ReactNode;
}

function Section({ title, footnote, children }: SectionProps) {
  return (
    <View className="gap-3">
      <Text variant="label" tone="muted" weight="semibold" className="uppercase">
        {title}
      </Text>
      {children}
      {footnote ? (
        <Text variant="caption" tone="subtle">
          {footnote}
        </Text>
      ) : null}
    </View>
  );
}

interface ThemeOptionRowProps {
  label: string;
  description: string;
  selected: boolean;
  divided: boolean;
  onPress: () => void;
}

function ThemeOptionRow({ label, description, selected, divided, onPress }: ThemeOptionRowProps) {
  const colors = useThemeColors();

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityHint={description}
      accessibilityState={{ selected, checked: selected }}
      className={cn(
        'min-h-touch-min flex-row items-center justify-between gap-4 px-4 py-3',
        'active:bg-surface-secondary',
        divided && 'border-t border-border',
      )}
    >
      <View className="flex-1 gap-0.5">
        <Text variant="body" weight="medium">
          {label}
        </Text>
        <Text variant="caption" tone="subtle">
          {description}
        </Text>
      </View>
      {selected ? <Ionicons name="checkmark" size={20} color={colors.primary} /> : null}
    </Pressable>
  );
}

interface InfoRowProps {
  label: string;
  value: string;
  divided: boolean;
}

function InfoRow({ label, value, divided }: InfoRowProps) {
  return (
    <View
      className={cn(
        'flex-row items-start justify-between gap-4 px-4 py-3',
        divided && 'border-t border-border',
      )}
    >
      <Text variant="bodySm" tone="muted">
        {label}
      </Text>
      <Text variant="bodySm" weight="medium" className="flex-1 text-right" selectable>
        {value}
      </Text>
    </View>
  );
}

interface NavRowProps {
  label: string;
  description: string;
  icon: keyof typeof Ionicons.glyphMap;
  divided: boolean;
  onPress: () => void;
}

function NavRow({ label, description, icon, divided, onPress }: NavRowProps) {
  const colors = useThemeColors();

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={description}
      className={cn(
        'min-h-touch-min flex-row items-center gap-3 px-4 py-3',
        'active:bg-surface-secondary',
        divided && 'border-t border-border',
      )}
    >
      <Ionicons name={icon} size={20} color={colors.subtle} />
      <View className="flex-1 gap-0.5">
        <Text variant="body" weight="medium">
          {label}
        </Text>
        <Text variant="caption" tone="subtle">
          {description}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={CHEVRON_SIZE} color={colors.subtle} />
    </Pressable>
  );
}

interface AccountCardProps {
  user: AuthUser;
}

function AccountCard({ user }: AccountCardProps) {
  return (
    <Card variant="outlined" padding="none" className="overflow-hidden">
      <View className="min-h-touch-min flex-row items-center gap-3 px-4 py-3">
        <Avatar name={user.name} size="md" />
        <View className="flex-1 gap-0.5">
          <Text variant="body" weight="semibold" numberOfLines={1}>
            {user.name}
          </Text>
          {/* Email is optional for company users, who sign in with a username. */}
          {user.email ? (
            <Text variant="bodySm" tone="muted" numberOfLines={1} selectable>
              {user.email}
            </Text>
          ) : null}
        </View>
        {/* Platform authority is worth surfacing; ordinary membership is not —
            a member's role belongs to the company card below. */}
        {user.globalRole === 'SUPER_ADMIN' ? <Badge label="Platform" tone="primary" /> : null}
      </View>
    </Card>
  );
}

interface CompanyCardProps {
  membership: CompanyMembership;
}

function CompanyCard({ membership }: CompanyCardProps) {
  return (
    <View className="min-h-touch-min flex-row items-center gap-3 px-4 py-3">
      <Avatar name={membership.company.name} size="md" />
      <View className="flex-1 gap-0.5">
        <Text variant="body" weight="semibold" numberOfLines={1}>
          {membership.company.name}
        </Text>
        <Text variant="bodySm" tone="muted" numberOfLines={1}>
          {membership.company.code} · {membership.username}
        </Text>
      </View>
      <Badge label={COMPANY_ROLE_LABEL[membership.role]} tone="primary" />
    </View>
  );
}

export default function SettingsScreen() {
  const router = useRouter();
  const { mode, setMode } = useTheme();
  const user = useCurrentUser();
  const logout = useLogout();

  const activeCompany = useActiveCompany();
  const companies = useCompanies();
  const canUpdateCompany = useHasPermission(UPDATE_COMPANY);
  const canManageMembers = useHasPermission(MANAGE_MEMBERS);
  const canReadCatalog = useHasPermission(READ_CATEGORIES);
  /*
   * MANAGER and ADMIN, per the permission matrix. Hiding the row from STAFF is
   * a COURTESY and not the protection — the API refuses `GET /audit-logs`
   * without `audit:read` whatever the app chooses to render. Section 80.
   */
  const canReadAudit = useHasPermission(READ_AUDIT);

  // `expoConfig` is null in a few runtimes (bare builds, some web targets), so
  // both reads are optional rather than assumed.
  const appName = Constants.expoConfig?.name ?? 'Stocker';
  const appVersion = Constants.expoConfig?.version ?? 'unknown';

  // The catalog taxonomies are reachable from here rather than from a tab of
  // their own: they are set up once and edited rarely, unlike products.
  const catalogRows = [
    canReadCatalog
      ? {
          key: 'categories',
          label: 'Categories',
          description: 'How products are grouped',
          icon: 'pricetags-outline' as const,
          href: '/categories' as const,
        }
      : null,
    canReadCatalog
      ? {
          key: 'brands',
          label: 'Brands',
          description: 'Manufacturers and labels',
          icon: 'ribbon-outline' as const,
          href: '/brands' as const,
        }
      : null,
  ].filter((row): row is NonNullable<typeof row> => row !== null);

  const adminRows = [
    canUpdateCompany
      ? {
          key: 'profile',
          label: 'Company profile',
          description: 'Name and company code',
          icon: 'business-outline' as const,
          href: '/company-profile' as const,
        }
      : null,
    canManageMembers
      ? {
          key: 'members',
          label: 'Members',
          description: 'Create users, roles and passwords',
          icon: 'people-outline' as const,
          href: '/company-members' as const,
        }
      : null,
    canReadAudit
      ? {
          key: 'audit',
          label: 'Activity log',
          // Says what it answers rather than what it is. "Audit log" is the
          // right word for the collection and the wrong one for a menu row:
          // the question people arrive with is who did something.
          description: 'Who did what, and when',
          icon: 'time-outline' as const,
          href: '/audit' as const,
        }
      : null,
  ].filter((row): row is NonNullable<typeof row> => row !== null);

  return (
    <Screen scroll padded>
      <Header large title="Settings" subtitle="Company, account and appearance" />

      <View className="gap-6 pb-6">
        {user?.globalRole === 'SUPER_ADMIN' ? (
          <Section title="Platform">
            <Card variant="outlined" padding="none" className="overflow-hidden">
              <NavRow
                label="Companies"
                description="Create companies and their first admin"
                icon="business-outline"
                divided={false}
                onPress={() => router.push('/platform-companies')}
              />
            </Card>
          </Section>
        ) : null}

        {activeCompany ? (
          <Section
            title="Company"
            footnote={
              companies.length > 1
                ? 'You belong to more than one company. Switching changes what every screen shows.'
                : undefined
            }
          >
            <Card variant="outlined" padding="none" className="overflow-hidden">
              <CompanyCard membership={activeCompany} />

              {adminRows.map((row, index) => (
                <NavRow
                  key={row.key}
                  label={row.label}
                  description={row.description}
                  icon={row.icon}
                  divided={index === 0 ? true : true}
                  onPress={() => router.push(row.href)}
                />
              ))}
            </Card>

            {companies.length > 1 ? (
              <Button
                label="Switch company"
                variant="outline"
                fullWidth
                leftIcon="swap-horizontal-outline"
                onPress={() => router.push('/select-company')}
                accessibilityHint="Opens the company picker"
              />
            ) : null}
          </Section>
        ) : null}

        {catalogRows.length > 0 ? (
          <Section title="Catalog" footnote="Products themselves live on the Products tab.">
            <Card variant="outlined" padding="none" className="overflow-hidden">
              {catalogRows.map((row, index) => (
                <NavRow
                  key={row.key}
                  label={row.label}
                  description={row.description}
                  icon={row.icon}
                  divided={index > 0}
                  onPress={() => router.push(row.href)}
                />
              ))}
            </Card>
          </Section>
        ) : null}

        <Section
          title="Notifications"
          footnote="Alerts always appear in the notification centre. These settings control the buzz."
        >
          <Card variant="outlined" padding="none" className="overflow-hidden">
            <NavRow
              label="Push notifications"
              description="Choose which alerts reach this device"
              icon="notifications-outline"
              divided={false}
              onPress={() => router.push('/notification-settings')}
            />
            <NavRow
              label="Notification centre"
              description="Everything you have been told"
              icon="list-outline"
              divided
              onPress={() => router.push('/notifications')}
            />
          </Card>
        </Section>

        <Section title="Account" footnote="Signing out clears the saved session on this device.">
          {user ? <AccountCard user={user} /> : null}

          <Button
            label="Sign out"
            variant="destructive"
            fullWidth
            leftIcon="log-out-outline"
            loading={logout.isPending}
            onPress={() => {
              // Clearing the session flips `(app)/_layout` into a redirect, so
              // navigation happens on its own. Calling `router.replace` here as
              // well would race that redirect.
              logout.mutate();
            }}
            accessibilityHint="Signs out and returns to the sign in screen"
          />
        </Section>

        <Section
          title="Appearance"
          footnote="System follows the device setting and updates without a restart."
        >
          <Card variant="outlined" padding="none" className="overflow-hidden">
            <View accessibilityRole="radiogroup">
              {THEME_OPTIONS.map((option, index) => (
                <ThemeOptionRow
                  key={option.mode}
                  label={option.label}
                  description={option.description}
                  selected={mode === option.mode}
                  divided={index > 0}
                  onPress={() => setMode(option.mode)}
                />
              ))}
            </View>
          </Card>
        </Section>

        {/* The component gallery lost its tab when Sales gained one — seven tabs
            put every target under the minimum touch size. It keeps its route. */}
        <Section title="Developer" footnote="A gallery of the shared components and their states.">
          <Card variant="outlined" padding="none" className="overflow-hidden">
            <NavRow
              label="Design system"
              description="Every shared component, in both themes"
              icon="layers-outline"
              divided={false}
              onPress={() => router.push('/design-system')}
            />
          </Card>
        </Section>

        <Section
          title="About"
          footnote="The API base URL is baked in at build time; it is shown here to make misconfiguration obvious."
        >
          <Card variant="outlined" padding="none" className="overflow-hidden">
            <InfoRow label="Application" value={appName} divided={false} />
            <InfoRow label="Version" value={appVersion} divided />
            <InfoRow label="API base URL" value={env.apiUrl} divided />
          </Card>
        </Section>
      </View>
    </Screen>
  );
}
