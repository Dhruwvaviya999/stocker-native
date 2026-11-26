import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useForm } from 'react-hook-form';
import { View } from 'react-native';

import { EmptyState } from '@/components/feedback';
import { FormField } from '@/components/form';
import { Header, Screen } from '@/components/layout';
import { Button, Card, Text } from '@/components/ui';
import {
  companyProfileSchema,
  COMPANY_ROLE_LABEL,
  useUpdateCompany,
  type CompanyProfileValues,
} from '@/features/companies';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { zodResolver } from '@/lib/validation';
import { useActiveCompany, useHasPermission } from '@/store/company-store';

const ICON_SIZE = 18;

/** Server-side permission name. Gates what this screen offers, never what it enforces. */
const UPDATE_COMPANY = 'company:update';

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

/**
 * Company settings.
 *
 * Only the name is editable. The company code is what every member types to
 * sign in — changing it would lock them all out at once —
 * and activation is a platform decision rather than one a company's own
 * administrator should be able to take by accident. Both are shown read-only so
 * the screen still answers "what is this company?".
 */
export default function CompanyProfileScreen() {
  const router = useRouter();
  const colors = useThemeColors();
  const activeCompany = useActiveCompany();
  const canUpdate = useHasPermission(UPDATE_COMPANY);
  const updateCompany = useUpdateCompany();

  const { control, handleSubmit, formState } = useForm<CompanyProfileValues>({
    resolver: zodResolver(companyProfileSchema),
    mode: 'onTouched',
    defaultValues: { name: activeCompany?.company.name ?? '' },
  });

  const submit = handleSubmit((values) => {
    updateCompany.mutate(values.name);
  });

  if (activeCompany === null) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <Header title="Company" onBack={() => router.back()} />
        <EmptyState
          icon="business-outline"
          title="No company selected"
          description="Choose a company first."
        />
      </Screen>
    );
  }

  return (
    <Screen scroll padded edges={['top', 'bottom']}>
      <Header title="Company" onBack={() => router.back()} />

      <View className="gap-6 pb-6">
        <Card variant="outlined" padding="none" className="overflow-hidden">
          <InfoRow label="Company code" value={activeCompany.company.code} divided={false} />
          <InfoRow label="Your username" value={activeCompany.username} divided />
          <InfoRow label="Your role" value={COMPANY_ROLE_LABEL[activeCompany.role]} divided />
          <InfoRow
            label="Status"
            value={activeCompany.company.isActive ? 'Active' : 'Suspended'}
            divided
          />
        </Card>

        {canUpdate ? (
          <View className="gap-4">
            <Text variant="label" tone="muted" weight="semibold" className="uppercase">
              Details
            </Text>

            {updateCompany.errorMessage ? (
              <View
                accessible
                accessibilityRole="alert"
                accessibilityLiveRegion="polite"
                className="flex-row items-start gap-2 rounded-lg bg-destructive-subtle px-4 py-3"
              >
                <View className="pt-0.5">
                  <Ionicons
                    name="alert-circle-outline"
                    size={ICON_SIZE}
                    color={colors.destructive}
                  />
                </View>
                <Text variant="bodySm" tone="destructive" className="flex-1">
                  {updateCompany.errorMessage}
                </Text>
              </View>
            ) : null}

            {updateCompany.isSuccess && !formState.isDirty ? (
              <View
                accessible
                accessibilityLiveRegion="polite"
                className="flex-row items-center gap-2 rounded-lg bg-success-subtle px-4 py-3"
              >
                <Ionicons name="checkmark-circle-outline" size={ICON_SIZE} color={colors.success} />
                <Text variant="bodySm" tone="success" className="flex-1">
                  Company name updated.
                </Text>
              </View>
            ) : null}

            <FormField
              control={control}
              name="name"
              label="Company name"
              required
              placeholder="Acme Trading"
              leftIcon="business-outline"
              autoCapitalize="words"
              returnKeyType="done"
              onSubmitEditing={() => {
                void submit();
              }}
            />

            <Button
              label="Save changes"
              fullWidth
              loading={updateCompany.isPending}
              onPress={() => {
                void submit();
              }}
              accessibilityHint="Saves the company name"
            />
          </View>
        ) : (
          <Text variant="bodySm" tone="subtle">
            Only company administrators can change these details.
          </Text>
        )}
      </View>
    </Screen>
  );
}
