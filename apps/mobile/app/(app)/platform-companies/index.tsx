import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Pressable, View } from 'react-native';

import { EmptyState, ErrorState, LoadingState } from '@/components/feedback';
import { FormField } from '@/components/form';
import { Header, Screen } from '@/components/layout';
import { Modal } from '@/components/overlay';
import { Avatar, Badge, Button, Card, Text } from '@/components/ui';
import {
  createCompanySchema,
  CredentialNotice,
  useCreateCompany,
  usePlatformCompanies,
  type CreateCompanyValues,
  type CreatedCompany,
} from '@/features/companies';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { zodResolver } from '@/lib/validation';
import { useCurrentUser } from '@/store/auth-store';

const ERROR_ICON_SIZE = 18;

const EMPTY_FORM: CreateCompanyValues = {
  name: '',
  code: '',
  adminName: '',
  adminPassword: '',
  adminEmail: '',
};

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

/**
 * Platform administration: every company, and creating a new one together with
 * its first administrator (always `admin01`).
 *
 * SUPER_ADMIN only. The screen checks the global role to decide what to offer;
 * the server enforces `platform:company_list` / `platform:company_create`
 * whatever the app renders.
 */
export default function PlatformCompaniesScreen() {
  const router = useRouter();
  const user = useCurrentUser();
  const isPlatformAdmin = user?.globalRole === 'SUPER_ADMIN';

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    // Nothing behind: the company screen's own fallback lands here, or a
    // link opened this list directly. '/' sends someone without an active
    // company on to the company selector, anyone else to the dashboard.
    router.replace('/');
  };

  const companies = usePlatformCompanies(isPlatformAdmin);
  const createCompany = useCreateCompany();

  const [formVisible, setFormVisible] = useState(false);
  const [created, setCreated] = useState<CreatedCompany | null>(null);

  const { control, handleSubmit, reset } = useForm<CreateCompanyValues>({
    resolver: zodResolver(createCompanySchema),
    mode: 'onTouched',
    defaultValues: EMPTY_FORM,
  });

  const closeForm = (): void => {
    setFormVisible(false);
    setCreated(null);
    reset(EMPTY_FORM);
    createCompany.reset();
  };

  const submit = handleSubmit((values) => {
    createCompany.mutate(
      {
        name: values.name,
        code: values.code,
        admin: {
          name: values.adminName,
          password: values.adminPassword,
          email: values.adminEmail,
        },
      },
      {
        onSuccess: (result) => {
          reset(EMPTY_FORM);
          setCreated(result);
        },
      },
    );
  });

  if (!isPlatformAdmin) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <Header title="Companies" onBack={goBack} />
        <EmptyState
          icon="lock-closed-outline"
          title="Not available"
          description="Only platform administrators can manage companies."
        />
      </Screen>
    );
  }

  return (
    <Screen scroll padded edges={['top', 'bottom']}>
      <Header title="Companies" subtitle="Platform" onBack={goBack} />

      <View className="gap-4 pb-6">
        {companies.isPending ? <LoadingState label="Loading companies" /> : null}

        {companies.isError ? (
          <ErrorState
            title="Couldn't load companies"
            onRetry={() => {
              void companies.refetch();
            }}
          />
        ) : null}

        {companies.data && companies.data.length > 0 ? (
          <Card variant="outlined" padding="none" className="overflow-hidden">
            {companies.data.map((company, index) => (
              <Pressable
                key={company.id}
                onPress={() =>
                  router.push({ pathname: '/platform-companies/[id]', params: { id: company.id } })
                }
                accessibilityRole="button"
                accessibilityLabel={`${company.name}, code ${company.code}${company.isActive ? '' : ', suspended'}`}
                accessibilityHint="Opens the company to reset an administrator's password"
                className={cn(
                  'min-h-touch-min flex-row items-center gap-3 px-4 py-3',
                  'active:bg-surface-secondary',
                  index > 0 && 'border-t border-border',
                  !company.isActive && 'opacity-60',
                )}
              >
                <Avatar name={company.name} size="md" />
                <View className="flex-1 gap-0.5">
                  <Text variant="body" weight="semibold" numberOfLines={1}>
                    {company.name}
                  </Text>
                  <Text variant="caption" tone="subtle" numberOfLines={1}>
                    {company.code}
                  </Text>
                </View>
                {company.isActive ? null : <Badge label="Suspended" tone="destructive" />}
              </Pressable>
            ))}
          </Card>
        ) : null}

        {companies.data && companies.data.length === 0 ? (
          <EmptyState
            icon="business-outline"
            title="No companies yet"
            description="Create the first company and its administrator."
          />
        ) : null}

        <Button
          label="Create company"
          leftIcon="add-outline"
          fullWidth
          onPress={() => setFormVisible(true)}
          accessibilityHint="Opens the form to create a company and its first administrator"
        />
      </View>

      <Modal
        visible={formVisible}
        onClose={closeForm}
        title={created === null ? 'Create company' : 'Company created'}
        footer={
          created === null ? (
            <View className="flex-row justify-end gap-2">
              <Button label="Cancel" variant="ghost" onPress={closeForm} />
              <Button
                label="Create"
                loading={createCompany.isPending}
                onPress={() => {
                  void submit();
                }}
              />
            </View>
          ) : (
            <View className="flex-row justify-end">
              <Button label="Done" onPress={closeForm} />
            </View>
          )
        }
      >
        {created !== null ? (
          <CredentialNotice
            name={created.admin.user.name}
            companyCode={created.company.code}
            username={created.admin.username}
          />
        ) : (
          <View className="gap-4">
            {createCompany.errorMessage ? (
              <InlineError message={createCompany.errorMessage} />
            ) : null}

            <FormField
              control={control}
              name="name"
              label="Company name"
              required
              placeholder="e.g. Step Enterprise"
              leftIcon="business-outline"
              autoCapitalize="words"
              returnKeyType="next"
            />

            <FormField
              control={control}
              name="code"
              label="Company code"
              required
              placeholder="e.g. STEP"
              leftIcon="key-outline"
              autoCapitalize="characters"
              autoCorrect={false}
              autoComplete="off"
              returnKeyType="next"
            />

            <Text variant="label" tone="muted" weight="medium">
              First administrator (username admin01)
            </Text>

            <FormField
              control={control}
              name="adminName"
              label="Admin name"
              required
              placeholder="Full name"
              leftIcon="person-outline"
              autoCapitalize="words"
              returnKeyType="next"
            />

            <FormField
              control={control}
              name="adminPassword"
              label="Admin password"
              required
              placeholder="Set their password"
              leftIcon="lock-closed-outline"
              secure
              textContentType="newPassword"
              autoComplete="new-password"
              returnKeyType="next"
            />

            <FormField
              control={control}
              name="adminEmail"
              label="Admin email (optional)"
              placeholder="them@company.com"
              leftIcon="mail-outline"
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              textContentType="emailAddress"
              autoComplete="email"
              returnKeyType="done"
            />
          </View>
        )}
      </Modal>
    </Screen>
  );
}
