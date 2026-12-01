import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';

import { TextInput } from '@/components/form';
import { BottomSheet } from '@/components/overlay';
import { Button, Pressable, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import { EntityPicker } from './entity-picker';
import { SizeTypeChips } from './size-type-chips';
import { inputToPaise, paiseToInput } from '@/lib/format';
import {
  EMPTY_PRODUCT_FILTERS,
  PRODUCT_SORTS,
  PRODUCT_SORT_LABEL,
  type ProductFilters,
  type ProductSort,
} from './types';

const CHECK_ICON_SIZE = 20;
const SHEET_MAX_HEIGHT = 460;

type StatusOption = 'any' | 'active' | 'inactive';

const STATUS_OPTIONS: readonly { value: StatusOption; label: string }[] = [
  { value: 'any', label: 'Any status' },
  { value: 'active', label: 'Active only' },
  { value: 'inactive', label: 'Inactive only' },
];

function toStatusOption(isActive: boolean | null): StatusOption {
  if (isActive === null) return 'any';
  return isActive ? 'active' : 'inactive';
}

function fromStatusOption(option: StatusOption): boolean | null {
  if (option === 'any') return null;
  return option === 'active';
}

interface ChoiceRowProps {
  label: string;
  selected: boolean;
  divided: boolean;
  onPress: () => void;
}

function ChoiceRow({ label, selected, divided, onPress }: ChoiceRowProps) {
  const colors = useThemeColors();

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ selected, checked: selected }}
      className={cn(
        'min-h-touch-min flex-row items-center justify-between gap-3 px-4 py-3',
        'active:bg-surface-secondary',
        divided && 'border-t border-border',
        selected && 'bg-primary/5',
      )}
    >
      <Text variant="body" weight={selected ? 'semibold' : 'regular'}>
        {label}
      </Text>
      {selected ? <Ionicons name="checkmark" size={CHECK_ICON_SIZE} color={colors.primary} /> : null}
    </Pressable>
  );
}

export interface ProductFilterSheetProps {
  visible: boolean;
  filters: ProductFilters;
  onClose: () => void;
  onApply: (filters: ProductFilters) => void;
}

/**
 * Filters and sorting, in a bottom sheet.
 *
 * The sheet edits a DRAFT and only reports it on Apply. Filtering live as the
 * user tweaks would fire a request per adjustment and shuffle the list under
 * the sheet they are still reading — and `search` is deliberately left out
 * entirely, because it has its own always-visible field on the list.
 */
export function ProductFilterSheet({
  visible,
  filters,
  onClose,
  onApply,
}: ProductFilterSheetProps) {
  const [draft, setDraft] = useState<ProductFilters>(filters);
  const [minPrice, setMinPrice] = useState('');
  const [maxPrice, setMaxPrice] = useState('');

  // Re-seeded whenever the sheet opens, so a cancelled edit is discarded and a
  // filter changed elsewhere is picked up. Done during render on the change,
  // not in an effect, so the sheet never paints the stale draft first.
  const [seeded, setSeeded] = useState<{ visible: boolean; filters: ProductFilters }>({
    visible: false,
    filters,
  });
  if (seeded.visible !== visible || seeded.filters !== filters) {
    setSeeded({ visible, filters });
    if (visible) {
      setDraft(filters);
      setMinPrice(filters.minPricePaise === null ? '' : paiseToInput(filters.minPricePaise));
      setMaxPrice(filters.maxPricePaise === null ? '' : paiseToInput(filters.maxPricePaise));
    }
  }

  const apply = (): void => {
    onApply({
      ...draft,
      minPricePaise: inputToPaise(minPrice),
      maxPricePaise: inputToPaise(maxPrice),
      // Never touched here — the list owns the search box.
      search: filters.search,
    });
    onClose();
  };

  const clear = (): void => {
    setDraft({ ...EMPTY_PRODUCT_FILTERS, search: filters.search, sort: draft.sort });
    setMinPrice('');
    setMaxPrice('');
  };

  return (
    <BottomSheet visible={visible} onClose={onClose} title="Filter and sort">
      <ScrollView style={{ maxHeight: SHEET_MAX_HEIGHT }} keyboardShouldPersistTaps="handled">
        <View className="gap-5 pb-2">
          <EntityPicker
            kind="category"
            label="Category"
            value={draft.categoryId}
            onChange={(id) => setDraft((current) => ({ ...current, categoryId: id }))}
          />

          <EntityPicker
            kind="brand"
            label="Brand"
            value={draft.brandId}
            onChange={(id) => setDraft((current) => ({ ...current, brandId: id }))}
          />

          <View className="gap-1.5">
            <Text variant="label" tone="muted" weight="medium">
              Status
            </Text>
            <View
              accessibilityRole="radiogroup"
              className="overflow-hidden rounded-md border border-border"
            >
              {STATUS_OPTIONS.map((option, index) => (
                <ChoiceRow
                  key={option.value}
                  label={option.label}
                  selected={toStatusOption(draft.isActive) === option.value}
                  divided={index > 0}
                  onPress={() =>
                    setDraft((current) => ({
                      ...current,
                      isActive: fromStatusOption(option.value),
                    }))
                  }
                />
              ))}
            </View>
          </View>

          <View className="gap-1.5">
            <Text variant="label" tone="muted" weight="medium">
              Size type
            </Text>
            <SizeTypeChips
              includeAll
              value={draft.sizeType}
              onChange={(sizeType) => setDraft((current) => ({ ...current, sizeType }))}
            />
          </View>

          <View className="gap-1.5">
            <Text variant="label" tone="muted" weight="medium">
              Selling price
            </Text>
            <View className="flex-row items-start gap-3">
              <View className="flex-1">
                <TextInput
                  value={minPrice}
                  onChangeText={setMinPrice}
                  placeholder="Min"
                  keyboardType="decimal-pad"
                  accessibilityLabel="Minimum price"
                />
              </View>
              <View className="flex-1">
                <TextInput
                  value={maxPrice}
                  onChangeText={setMaxPrice}
                  placeholder="Max"
                  keyboardType="decimal-pad"
                  accessibilityLabel="Maximum price"
                />
              </View>
            </View>
            <Text variant="caption" tone="subtle">
              In rupees. Leave either side blank for no limit.
            </Text>
          </View>

          <View className="gap-1.5">
            <Text variant="label" tone="muted" weight="medium">
              Sort by
            </Text>
            <View
              accessibilityRole="radiogroup"
              className="overflow-hidden rounded-md border border-border"
            >
              {PRODUCT_SORTS.map((sort: ProductSort, index) => (
                <ChoiceRow
                  key={sort}
                  label={PRODUCT_SORT_LABEL[sort]}
                  selected={draft.sort === sort}
                  divided={index > 0}
                  onPress={() => setDraft((current) => ({ ...current, sort }))}
                />
              ))}
            </View>
          </View>

          <View className="flex-row gap-3 pt-1">
            <View className="flex-1">
              <Button label="Clear" variant="outline" fullWidth onPress={clear} />
            </View>
            <View className="flex-1">
              <Button label="Apply" fullWidth onPress={apply} />
            </View>
          </View>
        </View>
      </ScrollView>
    </BottomSheet>
  );
}
