import Ionicons from '@expo/vector-icons/Ionicons';
import { memo } from 'react';
import { Pressable, View } from 'react-native';

import { Badge, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import type { Customer } from './types';

const AVATAR_SIZE = 44;

export interface CustomerCardProps {
  customer: Customer;
  onPress: () => void;
}

/** The customer's initials, so a list of names is scannable without images. */
function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0]!}${parts[parts.length - 1]![0]!}`.toUpperCase();
}

function CustomerCardComponent({ customer, onPress }: CustomerCardProps) {
  const colors = useThemeColors();

  const contact = [customer.phone, customer.email]
    .filter((part): part is string => part !== undefined && part !== '')
    .join(' · ');

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={customer.name}
      accessibilityHint="Opens this customer"
      className={cn(
        'min-h-touch-min flex-row items-center gap-3 border-b border-border px-gutter py-3',
        'active:bg-surface-secondary',
        // Inactive customers stay visible but visibly retired — their sales
        // still resolve, they just take no new ones.
        !customer.isActive && 'opacity-60',
      )}
    >
      <View
        style={{ width: AVATAR_SIZE, height: AVATAR_SIZE }}
        className="items-center justify-center rounded-full bg-surface-secondary"
      >
        <Text variant="bodySm" weight="semibold" tone="muted">
          {initials(customer.name)}
        </Text>
      </View>

      <View className="flex-1 gap-0.5">
        <Text variant="body" weight="semibold" numberOfLines={1}>
          {customer.name}
        </Text>
        {contact === '' ? null : (
          <Text variant="caption" tone="subtle" numberOfLines={1}>
            {contact}
          </Text>
        )}
        {customer.isActive ? null : <Badge label="Inactive" tone="neutral" className="mt-1" />}
      </View>

      <Ionicons name="chevron-forward" size={18} color={colors.subtle} />
    </Pressable>
  );
}

export const CustomerCard = memo(CustomerCardComponent);
