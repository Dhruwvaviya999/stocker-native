import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { View } from 'react-native';

import { EmptyState, LoadingState } from '@/components/feedback';
import { Field, FIELD_ICON_SIZE, FieldFrame, SearchInput } from '@/components/form';
import { BottomSheet } from '@/components/overlay';
import { Pressable, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { useDebouncedValue } from '@/lib/use-debounced-value';

import { EMPTY_CUSTOMER_FILTERS, type Customer } from './types';
import { useCustomerList } from './use-sales';

export interface CustomerPickerProps {
  /** `null` means a WALK-IN sale — a deliberate choice, not an empty field. */
  value: string | null;
  /** Shown while the sheet is closed, so the field reads without a lookup. */
  valueName?: string | null;
  onChange: (id: string | null, name: string | null) => void;
  error?: string;
  disabled?: boolean;
}

/**
 * Picks who a sale is for, or records that it is a walk-in.
 *
 * WALK-IN IS THE FIRST OPTION and always present, because it is the common case
 * on a shop floor and the server treats an absent customer as a valid sale
 * rather than an incomplete one. Making somebody create a "Cash Customer"
 * record to sell a pair of shoes would be the feature failing at its job.
 *
 * A bottom sheet with a SERVER-SIDE search rather than an inline dropdown: a
 * business with two thousand customers cannot scroll a picker, and loading them
 * all to filter on the device is exactly what is ruled out.
 *
 * ONLY ACTIVE CUSTOMERS are offered. The server refuses a sale against an
 * inactive one, so listing them here would only produce a rejection after the
 * user had already made a choice.
 */
export function CustomerPicker({
  value,
  valueName,
  onChange,
  error,
  disabled = false,
}: CustomerPickerProps) {
  const colors = useThemeColors();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');

  // The FIELD updates on every keystroke so typing never feels laggy; the QUERY
  // follows the debounced value.
  const debouncedSearch = useDebouncedValue(search);

  const { customers, query } = useCustomerList({
    ...EMPTY_CUSTOMER_FILTERS,
    search: debouncedSearch,
    isActive: true,
  });

  function close(): void {
    setOpen(false);
    setSearch('');
  }

  function select(customer: Customer): void {
    onChange(customer.id, customer.name);
    close();
  }

  function selectWalkIn(): void {
    onChange(null, null);
    close();
  }

  const label =
    value === null
      ? 'Walk-in customer'
      : valueName !== undefined && valueName !== null && valueName !== ''
        ? valueName
        : 'Selected customer';
  const hasError = typeof error === 'string' && error.length > 0;

  return (
    <View>
      <Field error={error}>
        <Pressable
          onPress={() => setOpen(true)}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel="Choose customer"
          accessibilityValue={{ text: label }}
          accessibilityState={{ disabled }}
          className="active:opacity-80"
        >
          {/* M3 outlined dropdown field. Always floated: a walk-in is a value, not a blank. */}
          <FieldFrame
            label="Customer"
            floated
            error={hasError}
            disabled={disabled}
            trailing={<Ionicons name="chevron-down" size={FIELD_ICON_SIZE} color={colors.muted} />}
          >
            <Text variant="body" numberOfLines={1}>
              {label}
            </Text>
          </FieldFrame>
        </Pressable>
      </Field>

      <BottomSheet visible={open} onClose={close} title="Select customer">
        <View className="gap-3 pb-2">
          <SearchInput value={search} onChangeText={setSearch} placeholder="Search name or phone" />

          <Pressable
            onPress={selectWalkIn}
            accessibilityRole="button"
            accessibilityLabel="Walk-in customer"
            accessibilityHint="Records this sale without a named customer"
            accessibilityState={{ selected: value === null }}
            className={cn(
              'min-h-touch-min flex-row items-center justify-between rounded-md px-3 py-3',
              'border border-border active:bg-surface-secondary',
            )}
          >
            <View className="flex-1 gap-0.5">
              <Text variant="body">Walk-in customer</Text>
              <Text variant="caption" tone="subtle">
                No name recorded against this sale
              </Text>
            </View>
            {value === null ? (
              <Ionicons name="checkmark" size={18} color={colors.primary} />
            ) : null}
          </Pressable>

          {query.isPending ? <LoadingState label="Loading customers" size="sm" /> : null}

          {/* Plain rows, not a list: the sheet itself scrolls. */}
          {query.isSuccess ? (
            customers.length === 0 ? (
              <EmptyState
                icon="people-outline"
                title={debouncedSearch === '' ? 'No customers yet' : 'No matching customers'}
              />
            ) : (
              <View>
                {customers.map((item) => (
                  <Pressable
                    key={item.id}
                    onPress={() => select(item)}
                    accessibilityRole="button"
                    accessibilityLabel={item.name}
                    accessibilityState={{ selected: item.id === value }}
                    className={cn(
                      'min-h-touch-min flex-row items-center justify-between rounded-md px-3 py-3',
                      'active:bg-surface-secondary',
                    )}
                  >
                    <View className="flex-1 gap-0.5">
                      <Text variant="body" numberOfLines={1}>
                        {item.name}
                      </Text>
                      {item.phone === undefined ? null : (
                        <Text variant="caption" tone="subtle" numberOfLines={1}>
                          {item.phone}
                        </Text>
                      )}
                    </View>
                    {item.id === value ? (
                      <Ionicons name="checkmark" size={18} color={colors.primary} />
                    ) : null}
                  </Pressable>
                ))}
              </View>
            )
          ) : null}
        </View>
      </BottomSheet>
    </View>
  );
}
