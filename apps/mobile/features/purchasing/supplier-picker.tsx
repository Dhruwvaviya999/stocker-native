import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { View } from 'react-native';

import { EmptyState, LoadingState } from '@/components/feedback';
import { Field, FIELD_ICON_SIZE, FieldFrame, SearchInput } from '@/components/form';
import { BottomSheet } from '@/components/overlay';
import { Pressable, Text } from '@/components/ui';
import { typography } from '@/constants/theme';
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

  const hasError = typeof error === 'string' && error.length > 0;
  const displayName =
    valueName !== undefined && valueName !== null && valueName !== '' ? valueName : null;

  return (
    <View>
      <Field error={error}>
        <Pressable
          onPress={() => setOpen(true)}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel="Choose supplier"
          accessibilityState={{ disabled }}
          className="active:opacity-80"
        >
          {/* M3 outlined dropdown field: the resting label is the prompt. */}
          <FieldFrame
            label="Supplier"
            required
            floated={displayName !== null}
            error={hasError}
            disabled={disabled}
            trailing={<Ionicons name="chevron-down" size={FIELD_ICON_SIZE} color={colors.muted} />}
          >
            {/* One body line tall even while empty, so the field stays 56px. */}
            <View style={{ minHeight: typography.body.lineHeight }} className="justify-center">
              {displayName === null ? null : (
                <Text variant="body" numberOfLines={1}>
                  {displayName}
                </Text>
              )}
            </View>
          </FieldFrame>
        </Pressable>
      </Field>

      <BottomSheet visible={open} onClose={() => setOpen(false)} title="Select supplier">
        <View className="gap-3 pb-2">
          <SearchInput value={search} onChangeText={setSearch} placeholder="Search suppliers" />

          {query.isPending ? <LoadingState label="Loading suppliers" size="sm" /> : null}

          {/* Plain rows, not a list: the sheet itself scrolls. */}
          {query.isSuccess ? (
            suppliers.length === 0 ? (
              <EmptyState
                icon="people-outline"
                title={debouncedSearch === '' ? 'No suppliers yet' : 'No matching suppliers'}
              />
            ) : (
              <View>
                {suppliers.map((item) => (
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
                ))}
              </View>
            )
          ) : null}
        </View>
      </BottomSheet>
    </View>
  );
}
