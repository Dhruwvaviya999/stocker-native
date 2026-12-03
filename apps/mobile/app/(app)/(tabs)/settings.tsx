import Ionicons from '@expo/vector-icons/Ionicons';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Header, Screen } from '@/components/layout';
import { Avatar, Badge, Button, Card, Pressable, RadioMark, Text } from '@/components/ui';
import { useLogout, type AuthUser } from '@/features/auth';
import { COMPANY_ROLE_LABEL, type CompanyMembership } from '@/features/companies';
import { cn } from '@/lib/cn';
import { env } from '@/lib/env';
import { useTheme, useThemeColors, type Palette, type ThemeMode } from '@/lib/theme';
import { useCurrentUser } from '@/store/auth-store';
import { useActiveCompany, useCompanies, useHasPermission } from '@/store/company-store';

const THEME_OPTIONS: readonly { mode: ThemeMode; label: string; description?: string }[] = [
  { mode: 'light', label: 'Light' },
  { mode: 'dark', label: 'Dark' },
  { mode: 'system', label: 'System', description: 'Follows the device setting' },
];

const PALETTE_OPTIONS: readonly { palette: Palette; label: string; description: string }[] = [
  { palette: 'monochrome', label: 'Monochrome', description: 'Black and white' },
  { palette: 'system', label: 'Phone theme', description: 'Colours from your wallpaper' },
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
  description?: string;
  selected: boolean;
  divided: boolean;
  onPress: () => void;
}

function ThemeOptionRow({ label, description, selected, divided, onPress }: ThemeOptionRowProps) {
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
      <RadioMark selected={selected} />
      <View className="flex-1 gap-0.5">
        <Text variant="body" weight="medium">
          {label}
        </Text>
        {description === undefined ? null : (
          <Text variant="caption" tone="subtle">
            {description}
          </Text>
        )}
      </View>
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
  icon: keyof typeof Ionicons.glyphMap;
  divided: boolean;
  onPress: () => void;
}

function NavRow({ label, icon, divided, onPress }: NavRowProps) {
  const colors = useThemeColors();

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      className={cn(
        'min-h-touch-min flex-row items-center gap-3 px-4 py-3',
        'active:bg-surface-secondary',
        divided && 'border-t border-border',
      )}
    >
      <Ionicons name={icon} size={20} color={colors.subtle} />
      <Text variant="body" weight="medium" className="flex-1">
        {label}
      </Text>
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
        {user.globalRole === 'SUPER_ADMIN' ? <Badge label="Platform" tone="info" /> : null}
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
      <Badge label={COMPANY_ROLE_LABEL[membership.role]} tone="info" />
    </View>
  );
}

export default function SettingsScreen() {
  const router = useRouter();
  const { mode, setMode, palette, setPalette, systemPaletteAvailable } = useTheme();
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
          icon: 'pricetags-outline' as const,
          href: '/categories' as const,
        }
      : null,
    canReadCatalog
      ? {
          key: 'brands',
          label: 'Brands',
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
          icon: 'business-outline' as const,
          href: '/company-profile' as const,
        }
      : null,
    canManageMembers
      ? {
          key: 'members',
          label: 'Members',
          icon: 'people-outline' as const,
          href: '/company-members' as const,
        }
      : null,
    canReadAudit
      ? {
          key: 'audit',
          // "Activity log", not "Audit log": the right word for the collection
          // is the wrong one for a menu row.
          label: 'Activity log',
          icon: 'time-outline' as const,
          href: '/audit' as const,
        }
      : null,
  ].filter((row): row is NonNullable<typeof row> => row !== null);

  return (
    <Screen scroll padded>
      <Header large title="Settings" />

      <View className="gap-6 pb-6">
        {user?.globalRole === 'SUPER_ADMIN' ? (
          <Section title="Platform">
            <Card variant="outlined" padding="none" className="overflow-hidden">
              <NavRow
                label="Companies"
                icon="business-outline"
                divided={false}
                onPress={() => router.push('/platform-companies')}
              />
            </Card>
          </Section>
        ) : null}

        {activeCompany ? (
          <Section title="Company">
            <Card variant="outlined" padding="none" className="overflow-hidden">
              <CompanyCard membership={activeCompany} />

              {adminRows.map((row, index) => (
                <NavRow
                  key={row.key}
                  label={row.label}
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
          <Section title="Catalog" footnote="Products are on the Products tab.">
            <Card variant="outlined" padding="none" className="overflow-hidden">
              {catalogRows.map((row, index) => (
                <NavRow
                  key={row.key}
                  label={row.label}
                  icon={row.icon}
                  divided={index > 0}
                  onPress={() => router.push(row.href)}
                />
              ))}
            </Card>
          </Section>
        ) : null}

        <Section title="Notifications">
          <Card variant="outlined" padding="none" className="overflow-hidden">
            <NavRow
              label="Push notifications"
              icon="notifications-outline"
              divided={false}
              onPress={() => router.push('/notification-settings')}
            />
            <NavRow
              label="Notification centre"
              icon="list-outline"
              divided
              onPress={() => router.push('/notifications')}
            />
          </Card>
        </Section>

        <Section title="Account">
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

        <Section title="Appearance">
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

        {/* Only where the phone can supply a palette: iOS and Android 11 and
            older have nothing to offer, so the choice would be a dead switch. */}
        {systemPaletteAvailable ? (
          <Section title="Colours">
            <Card variant="outlined" padding="none" className="overflow-hidden">
              <View accessibilityRole="radiogroup">
                {PALETTE_OPTIONS.map((option, index) => (
                  <ThemeOptionRow
                    key={option.palette}
                    label={option.label}
                    description={option.description}
                    selected={palette === option.palette}
                    divided={index > 0}
                    onPress={() => setPalette(option.palette)}
                  />
                ))}
              </View>
            </Card>
          </Section>
        ) : null}

        {/* The component gallery lost its tab when Sales gained one — seven tabs
            put every target under the minimum touch size. It keeps its route. */}
        <Section title="Developer">
          <Card variant="outlined" padding="none" className="overflow-hidden">
            <NavRow
              label="Design system"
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
