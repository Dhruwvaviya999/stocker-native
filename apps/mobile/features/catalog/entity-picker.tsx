import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { View } from 'react-native';

import { EmptyState, ErrorState, LoadingState } from '@/components/feedback';
import { Field, FIELD_ICON_SIZE, FieldFrame, SearchInput } from '@/components/form';
import { BottomSheet } from '@/components/overlay';
import { Pressable, Text } from '@/components/ui';
import { typography } from '@/constants/theme';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { useDebouncedValue } from '@/lib/use-debounced-value';

import { useBrands, useCategories } from './use-catalog';

const CHECK_ICON_SIZE = 20;

export type EntityKind = 'category' | 'brand';

export interface EntityPickerProps {
  kind: EntityKind;
  label: string;
  value: string | null;
  /** Shown while the sheet is closed, so the field reads without a lookup. */
  valueName?: string | null;
  onChange: (id: string, name: string) => void;
  error?: string;
  required?: boolean;
  disabled?: boolean;
}

interface Option {
  id: string;
  name: string;
}

/**
 * Picks a category or a brand.
 *
 * A bottom sheet with a search box rather than an inline dropdown: a shop with
 * forty brands cannot use a picker that only works for five, and searching is
 * SERVER-SIDE, so the list never has to be fully loaded to be usable.
 *
 * Only ACTIVE options are offered — the server refuses to file a product under
 * a retired category, so showing one would be offering an action that fails.
 */
export function EntityPicker({
  kind,
  label,
  value,
  valueName,
  onChange,
  error,
  required = false,
  disabled = false,
}: EntityPickerProps) {
  const colors = useThemeColors();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search);

  // Both hooks always run — React forbids calling one conditionally — and the
  // unused one is disabled by its own `enabled` guard costing a single render.
  const categories = useCategories(kind === 'category' ? debouncedSearch : '');
  const brands = useBrands(kind === 'brand' ? debouncedSearch : '');
  const query = kind === 'category' ? categories : brands;

  const options: Option[] = (query.data?.items ?? [])
    .filter((entity) => entity.isActive)
    .map((entity) => ({ id: entity.id, name: entity.name }));

  const hasError = typeof error === 'string' && error.length > 0;
  const displayName = valueName ?? options.find((option) => option.id === value)?.name ?? null;

  const select = (option: Option): void => {
    onChange(option.id, option.name);
    setOpen(false);
    setSearch('');
  };

  return (
    <View className="w-full">
      <Field error={error}>
        <Pressable
          onPress={() => setOpen(true)}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={`Opens the ${kind} picker`}
          accessibilityState={{ disabled }}
          className="active:opacity-80"
        >
          {/* M3 outlined dropdown field: the resting label is the prompt. */}
          <FieldFrame
            label={label}
            required={required}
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

      <BottomSheet
        visible={open}
        onClose={() => setOpen(false)}
        title={`Select a ${kind}`}
      >
        <View className="gap-3">
          <SearchInput
            value={search}
            onChangeText={setSearch}
            placeholder={`Search ${kind === 'category' ? 'categories' : 'brands'}`}
          />

          {query.isPending ? <LoadingState label="Loading" size="sm" /> : null}

          {query.isError ? (
            <ErrorState
              title="Couldn't load"
              onRetry={() => {
                void query.refetch();
              }}
            />
          ) : null}

          {query.data && options.length === 0 ? (
            <EmptyState
              icon="pricetag-outline"
              title={search === '' ? `No ${kind}s yet` : 'No matches'}
            />
          ) : null}

          {options.length > 0 ? (
            <View
              accessibilityRole="radiogroup"
              className="overflow-hidden rounded-md border border-border"
            >
              {options.map((option, index) => {
                const selected = option.id === value;

                return (
                  <Pressable
                    key={option.id}
                    onPress={() => select(option)}
                    accessibilityRole="radio"
                    accessibilityLabel={option.name}
                    accessibilityState={{ selected, checked: selected }}
                    className={cn(
                      'min-h-touch-min flex-row items-center justify-between gap-3 px-4 py-3',
                      'active:bg-surface-secondary',
                      index > 0 && 'border-t border-border',
                      selected && 'bg-primary/5',
                    )}
                  >
                    <Text variant="body" weight={selected ? 'semibold' : 'regular'}>
                      {option.name}
                    </Text>
                    {selected ? (
                      <Ionicons name="checkmark" size={CHECK_ICON_SIZE} color={colors.primary} />
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          ) : null}
        </View>
      </BottomSheet>
    </View>
  );
}
