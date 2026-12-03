import { View } from 'react-native';

import { Pressable, RadioMark, Text } from '@/components/ui';
import { cn } from '@/lib/cn';

import {
  ASSIGNABLE_COMPANY_ROLES,
  COMPANY_ROLE_DESCRIPTION,
  COMPANY_ROLE_LABEL,
  type CompanyRole,
} from './types';

export interface RolePickerProps {
  value: CompanyRole;
  onChange: (role: CompanyRole) => void;
  disabled?: boolean;
  label?: string;
}

/**
 * Company role selection.
 *
 * Each option carries a one-line description, because "Manager" means nothing
 * on its own and the person choosing is deciding what someone else may do.
 *
 * Only company roles are offered — SUPER_ADMIN is a platform role and is
 * absent from `ASSIGNABLE_COMPANY_ROLES` by construction, so it cannot appear
 * here even if this component is reused elsewhere.
 */
export function RolePicker({ value, onChange, disabled = false, label = 'Role' }: RolePickerProps) {
  return (
    <View className="w-full gap-1.5">
      <Text variant="label" tone="muted" weight="medium">
        {label}
      </Text>

      <View
        accessibilityRole="radiogroup"
        className="overflow-hidden rounded-md border border-border"
      >
        {ASSIGNABLE_COMPANY_ROLES.map((role, index) => {
          const selected = role === value;

          return (
            <Pressable
              key={role}
              onPress={() => onChange(role)}
              disabled={disabled}
              accessibilityRole="radio"
              accessibilityLabel={COMPANY_ROLE_LABEL[role]}
              accessibilityHint={COMPANY_ROLE_DESCRIPTION[role]}
              accessibilityState={{ selected, checked: selected, disabled }}
              className={cn(
                'min-h-touch-min flex-row items-center justify-between gap-3 px-4 py-3',
                'active:bg-surface-secondary',
                index > 0 && 'border-t border-border',
                disabled && 'opacity-60',
              )}
            >
              <RadioMark selected={selected} />
              <View className="flex-1 gap-0.5">
                <Text variant="body" weight="medium">
                  {COMPANY_ROLE_LABEL[role]}
                </Text>
                <Text variant="caption" tone="subtle">
                  {COMPANY_ROLE_DESCRIPTION[role]}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
