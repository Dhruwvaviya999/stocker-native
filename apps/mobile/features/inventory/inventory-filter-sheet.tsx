import { useState } from 'react';
import { View } from 'react-native';

import { BottomSheet } from '@/components/overlay';
import { Button, ChoiceRow, Text } from '@/components/ui';
import { EntityPicker, SizeTypeChips } from '@/features/catalog';

import { LocationChips } from './location-chips';
import {
  EMPTY_INVENTORY_FILTERS,
  INVENTORY_SORT_LABEL,
  INVENTORY_SORTS,
  STOCK_STATE_LABEL,
  STOCK_STATES,
  type InventoryFilters,
} from './types';

export interface InventoryFilterSheetProps {
  visible: boolean;
  filters: InventoryFilters;
  onClose: () => void;
  onApply: (filters: InventoryFilters) => void;
}

/**
 * The inventory list's filters and sorting, in a bottom sheet.
 *
 * Same contract as the product filter sheet: it edits a DRAFT and reports it
 * on Apply, so the list never shuffles under a sheet still being read, and
 * `search` is left to the list's own search bar.
 */
export function InventoryFilterSheet({
  visible,
  filters,
  onClose,
  onApply,
}: InventoryFilterSheetProps) {
  const [draft, setDraft] = useState<InventoryFilters>(filters);

  // Re-seeded whenever the sheet opens, so a cancelled edit is discarded and a
  // filter changed elsewhere is picked up. Done during render on the change,
  // not in an effect, so the sheet never paints the stale draft first.
  const [seeded, setSeeded] = useState<{ visible: boolean; filters: InventoryFilters }>({
    visible: false,
    filters,
  });
  if (seeded.visible !== visible || seeded.filters !== filters) {
    setSeeded({ visible, filters });
    if (visible) setDraft(filters);
  }

  const apply = (): void => {
    // Never touched here — the list owns the search bar.
    onApply({ ...draft, search: filters.search });
    onClose();
  };

  const clear = (): void => {
    setDraft({ ...EMPTY_INVENTORY_FILTERS, search: filters.search, sort: draft.sort });
  };

  return (
    <BottomSheet visible={visible} onClose={onClose} title="Filter and sort">
      <View className="gap-5 pb-2">
        <View className="gap-1.5">
          <Text variant="label" tone="muted" weight="medium">
            Location
          </Text>
          <LocationChips
            scrollable={false}
            value={draft.location}
            onChange={(location) => setDraft((current) => ({ ...current, location }))}
          />
        </View>

        <View className="gap-1.5">
          <Text variant="label" tone="muted" weight="medium">
            Stock
          </Text>
          <View
            accessibilityRole="radiogroup"
            className="overflow-hidden rounded-md border border-border"
          >
            <ChoiceRow
              label="Any stock"
              selected={draft.stockState === null}
              onPress={() => setDraft((current) => ({ ...current, stockState: null }))}
            />
            {STOCK_STATES.map((state) => (
              <ChoiceRow
                key={state}
                label={STOCK_STATE_LABEL[state]}
                selected={draft.stockState === state}
                divided
                onPress={() => setDraft((current) => ({ ...current, stockState: state }))}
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
            Sort by
          </Text>
          <View
            accessibilityRole="radiogroup"
            className="overflow-hidden rounded-md border border-border"
          >
            {INVENTORY_SORTS.map((sort, index) => (
              <ChoiceRow
                key={sort}
                label={INVENTORY_SORT_LABEL[sort]}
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
    </BottomSheet>
  );
}
