import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { FlatList, View } from 'react-native';

import { EmptyState, LoadingState } from '@/components/feedback';
import { SearchInput } from '@/components/form';
import { BottomSheet } from '@/components/overlay';
import { Pressable, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { useDebouncedValue } from '@/lib/use-debounced-value';

import { EMPTY_SUPPLIER_FILTERS, type Supplier } from './types';
import { useSupplierList } from './use-purchasing';

export interface SupplierPickerProps {
  value: string | null;
  /** Shown while the sheet is closed, so the field reads without a lookup. */
  valueName?: string | null;
  onChange: (id: string, name: string) => void;
  error?: string;
  disabled?: boolean;
}

/**
 * Picks the supplier an order is placed with.
 *
 * A bottom sheet with a SERVER-SIDE search rather than an inline dropdown: a
 * business with two hundred suppliers cannot scroll a picker, and loading them
 * all to filter on the device is exactly what section 66 rules out.
 *
 * ONLY ACTIVE SUPPLIERS are offered. The server refuses an order against an
 * inactive one, so listing them here would only produce a rejection after the
 * user had already made a choice.
 */
export function SupplierPicker({
  value,
  valueName,
  onChange,
  error,
  disabled = false,
}: SupplierPickerProps) {
  const colors = useThemeColors();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');

  // The FIELD updates on every keystroke so typing never feels laggy; the QUERY
  // follows the debounced value.
  const debouncedSearch = useDebouncedValue(search);

  const { suppliers, query } = useSupplierList({
    ...EMPTY_SUPPLIER_FILTERS,
    search: debouncedSearch,
    isActive: true,
  });

  function select(supplier: Supplier): void {
    onChange(supplier.id, supplier.name);
    setOpen(false);
    setSearch('');
  }

  return (
    <View className="gap-1.5">
      <Pressable
        onPress={() => setOpen(true)}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel="Choose supplier"
        accessibilityState={{ disabled }}
        // M3 filled dropdown field: the label sits inside, above the value.
        className={cn(
          'min-h-14 flex-row items-center justify-between gap-2 rounded-t-xs border-b bg-surface-secondary px-4 py-2',
          error === undefined ? 'border-border-strong' : 'border-destructive',
          disabled && 'opacity-50',
        )}
      >
        <View className="flex-1">
          <Text variant="caption" tone={error === undefined ? 'muted' : 'destructive'}>
            Supplier{' '}
            <Text variant="caption" tone="destructive">
              *
            </Text>
          </Text>
          <Text variant="body" tone={value === null ? 'subtle' : 'default'} numberOfLines={1}>
            {valueName !== undefined && valueName !== null && valueName !== ''
              ? valueName
              : 'Select a supplier'}
          </Text>
        </View>
        <Ionicons name="chevron-down" size={18} color={colors.subtle} />
      </Pressable>

      {error === undefined ? null : (
        <Text variant="caption" tone="destructive">
          {error}
        </Text>
      )}

      <BottomSheet visible={open} onClose={() => setOpen(false)} title="Select supplier">
        <View className="gap-3 pb-2">
          <SearchInput value={search} onChangeText={setSearch} placeholder="Search suppliers" />

          {query.isPending ? <LoadingState label="Loading suppliers" size="sm" /> : null}

          {query.isSuccess ? (
            <FlatList
              data={suppliers}
              keyExtractor={(item) => item.id}
              keyboardShouldPersistTaps="handled"
              // Bounded so the sheet cannot grow past the screen on a long list.
              style={{ maxHeight: 360 }}
              renderItem={({ item }) => (
                <Pressable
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
                    {item.contactPerson === undefined ? null : (
                      <Text variant="caption" tone="subtle" numberOfLines={1}>
                        {item.contactPerson}
                      </Text>
                    )}
                  </View>
                  {item.id === value ? (
                    <Ionicons name="checkmark" size={18} color={colors.primary} />
                  ) : null}
                </Pressable>
              )}
              ListEmptyComponent={
                <EmptyState
                  icon="people-outline"
                  title={debouncedSearch === '' ? 'No suppliers yet' : 'No matching suppliers'}
                  description={
                    debouncedSearch === ''
                      ? 'Add a supplier before raising a purchase order.'
                      : 'Try a different search.'
                  }
                />
              }
            />
          ) : null}
        </View>
      </BottomSheet>
    </View>
  );
}
