import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';

import { EmptyState, ErrorState, LoadingState } from '@/components/feedback';
import { SearchInput } from '@/components/form';
import { BottomSheet } from '@/components/overlay';
import { Pressable, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { useDebouncedValue } from '@/lib/use-debounced-value';

import { useBrands, useCategories } from './use-catalog';

const CHECK_ICON_SIZE = 20;
const CHEVRON_SIZE = 18;
/** Tall enough to show several options, short enough to leave context visible. */
const LIST_MAX_HEIGHT = 320;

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
      <Pressable
        onPress={() => setOpen(true)}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={`Opens the ${kind} picker`}
        accessibilityState={{ disabled }}
        // M3 filled dropdown field: the label sits inside, above the value.
        className={cn(
          'min-h-14 flex-row items-center justify-between gap-2 rounded-t-xs border-b bg-surface-secondary px-4 py-2',
          hasError ? 'border-destructive' : 'border-border-strong',
          disabled && 'opacity-60',
        )}
      >
        <View className="flex-1">
          <Text variant="caption" tone={hasError ? 'destructive' : 'muted'}>
            {label}
            {required ? <Text variant="caption" tone="destructive">{' *'}</Text> : null}
          </Text>
          <Text variant="body" tone={displayName === null ? 'subtle' : 'default'} numberOfLines={1}>
            {displayName ?? `Select a ${kind}`}
          </Text>
        </View>
        <Ionicons name="chevron-down" size={CHEVRON_SIZE} color={colors.subtle} />
      </Pressable>

      {hasError ? (
        <Text
          variant="caption"
          tone="destructive"
          className="mt-1.5"
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
        >
          {error}
        </Text>
      ) : null}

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
              description={
                search === ''
                  ? `Create a ${kind} first, then come back.`
                  : 'Try a different search.'
              }
            />
          ) : null}

          {options.length > 0 ? (
            <ScrollView
              style={{ maxHeight: LIST_MAX_HEIGHT }}
              keyboardShouldPersistTaps="handled"
              className="rounded-md border border-border"
            >
              <View accessibilityRole="radiogroup">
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
            </ScrollView>
          ) : null}
        </View>
      </BottomSheet>
    </View>
  );
}
