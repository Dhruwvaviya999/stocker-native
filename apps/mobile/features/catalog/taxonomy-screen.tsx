import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { EmptyState, ErrorState, LoadingState, useToast } from '@/components/feedback';
import { FormField, SearchInput } from '@/components/form';
import { Header } from '@/components/layout';
import { Modal } from '@/components/overlay';
import { Badge, Button, Card, Fab, FAB_CLEARANCE, Pressable, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { zodResolver } from '@/lib/validation';
import { useHasPermission } from '@/store/company-store';

import { taxonomySchema, type TaxonomyFormValues } from './schemas';
import type { Category } from './types';
import type { CatalogMutationResult, TaxonomyInput, TaxonomyUpdate } from './use-catalog';

const ERROR_ICON_SIZE = 18;
const CHEVRON_SIZE = 18;

/** Categories and brands are the same screen with different nouns. */
export interface TaxonomyScreenProps {
  title: string;
  /** Lowercase singular, used in sentences: "Add a brand". */
  noun: string;
  nounPlural: string;
  createPermission: string;
  updatePermission: string;
  query: {
    data?: { items: Category[] } | undefined;
    isPending: boolean;
    isError: boolean;
    refetch: () => unknown;
  };
  onSearchChange: (search: string) => void;
  create: CatalogMutationResult<TaxonomyInput, Category>;
  update: CatalogMutationResult<TaxonomyUpdate, Category>;
  onBack: () => void;
}

function InlineError({ message }: { message: string }) {
  const colors = useThemeColors();

  return (
    <View
      accessible
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      className="flex-row items-start gap-2 rounded-md bg-destructive-subtle px-4 py-3"
    >
      <View className="pt-0.5">
        <Ionicons name="alert-circle-outline" size={ERROR_ICON_SIZE} color={colors.destructive} />
      </View>
      <Text variant="bodySm" tone="destructive" className="flex-1">
        {message}
      </Text>
    </View>
  );
}

/**
 * Manages a flat, company-scoped taxonomy — categories or brands.
 *
 * One component for both, because they are the same screen: a searchable list,
 * a create form and an edit form, over a name, a description and an active
 * flag. Writing it twice would mean fixing every bug twice.
 */
export function TaxonomyScreen({
  title,
  noun,
  nounPlural,
  createPermission,
  updatePermission,
  query,
  onSearchChange,
  create,
  update,
  onBack,
}: TaxonomyScreenProps) {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const canCreate = useHasPermission(createPermission);
  const canUpdate = useHasPermission(updatePermission);
  const toast = useToast();
  // "category" -> "Category", for the start of a confirmation sentence.
  const nounTitle = `${noun.charAt(0).toUpperCase()}${noun.slice(1)}`;

  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<Category | null>(null);

  useEffect(() => {
    onSearchChange(debouncedSearch);
  }, [debouncedSearch, onSearchChange]);

  const { control, handleSubmit, reset } = useForm<TaxonomyFormValues>({
    resolver: zodResolver(taxonomySchema),
    mode: 'onTouched',
    defaultValues: { name: '', description: '' },
  });

  const open = (entity: Category | null): void => {
    setEditing(entity);
    reset({ name: entity?.name ?? '', description: entity?.description ?? '' });
    create.reset();
    update.reset();
    setEditorOpen(true);
  };

  const submit = handleSubmit((values) => {
    const input: TaxonomyInput = {
      name: values.name,
      ...(values.description === '' ? {} : { description: values.description }),
    };

    if (editing === null) {
      create.mutate(input, {
        onSuccess: () => {
          setEditorOpen(false);
          toast.success(`${nounTitle} created`, input.name);
        },
      });
      return;
    }
    update.mutate(
      { id: editing.id, ...input },
      {
        onSuccess: () => {
          setEditorOpen(false);
          toast.success(`${nounTitle} updated`, input.name);
        },
      },
    );
  });

  const items = query.data?.items ?? [];
  const errorMessage = editing === null ? create.errorMessage : update.errorMessage;
  const saving = editing === null ? create.isPending : update.isPending;

  // Room for the last row to scroll clear of the create button floating over the list.
  const fabClearance = canCreate ? FAB_CLEARANCE : 0;

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <View className="px-gutter">
        <Header title={title} onBack={onBack} />
      </View>

      <ScrollView
        className="flex-1"
        contentContainerClassName="gap-4 px-gutter"
        contentContainerStyle={{ paddingBottom: insets.bottom + 16 + fabClearance }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <SearchInput
          value={search}
          onChangeText={setSearch}
          placeholder={`Search ${nounPlural}`}
        />

        {query.isPending ? <LoadingState label={`Loading ${nounPlural}`} /> : null}

        {query.isError ? (
          <ErrorState
            title={`Couldn't load ${nounPlural}`}
            onRetry={() => {
              void query.refetch();
            }}
          />
        ) : null}

        {query.data && items.length === 0 ? (
          <EmptyState
            icon="pricetag-outline"
            title={search === '' ? `No ${nounPlural} yet` : 'No matches'}
          />
        ) : null}

        {items.length > 0 ? (
          <Card variant="outlined" padding="none" className="overflow-hidden">
            {items.map((entity, index) => (
              <Pressable
                key={entity.id}
                onPress={() => open(entity)}
                disabled={!canUpdate}
                accessibilityRole={canUpdate ? 'button' : 'text'}
                accessibilityLabel={entity.name}
                accessibilityHint={canUpdate ? `Edits ${entity.name}` : undefined}
                className={cn(
                  'min-h-touch-min flex-row items-center gap-3 px-4 py-3',
                  canUpdate && 'active:bg-surface-secondary',
                  index > 0 && 'border-t border-border',
                  !entity.isActive && 'opacity-60',
                )}
              >
                <View className="flex-1 gap-0.5">
                  <Text variant="body" weight="medium" numberOfLines={1}>
                    {entity.name}
                  </Text>
                  {entity.description === undefined ? null : (
                    <Text variant="caption" tone="subtle" numberOfLines={1}>
                      {entity.description}
                    </Text>
                  )}
                </View>

                {entity.isActive ? null : <Badge label="Inactive" tone="neutral" />}
                {canUpdate ? (
                  <Ionicons name="chevron-forward" size={CHEVRON_SIZE} color={colors.subtle} />
                ) : null}
              </Pressable>
            ))}
          </Card>
        ) : null}
      </ScrollView>

      <Modal
        visible={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={editing === null ? `Add ${noun}` : `Edit ${noun}`}
        footer={
          <View className="flex-row justify-end gap-2">
            <Button label="Cancel" variant="ghost" onPress={() => setEditorOpen(false)} />
            <Button
              label={editing === null ? 'Add' : 'Save'}
              loading={saving}
              onPress={() => {
                void submit();
              }}
            />
          </View>
        }
      >
        <View className="gap-4">
          {errorMessage === null ? null : <InlineError message={errorMessage} />}

          <FormField
            control={control}
            name="name"
            label="Name"
            required
            placeholder={noun === 'brand' ? 'Nike' : 'Shoes'}
            autoCapitalize="words"
            returnKeyType="next"
          />

          <FormField
            control={control}
            name="description"
            label="Description"
            placeholder="Optional"
            multiline
            numberOfLines={3}
          />

          {editing === null ? null : (
            <Button
              label={editing.isActive ? `Deactivate ${noun}` : `Reactivate ${noun}`}
              variant={editing.isActive ? 'destructive' : 'outline'}
              fullWidth
              leftIcon={editing.isActive ? 'archive-outline' : 'refresh-outline'}
              loading={update.isPending}
              onPress={() =>
                update.mutate(
                  { id: editing.id, isActive: !editing.isActive },
                  {
                    onSuccess: () => {
                      setEditorOpen(false);
                      toast.success(
                        `${nounTitle} ${editing.isActive ? 'deactivated' : 'reactivated'}`,
                        editing.name,
                      );
                    },
                  },
                )
              }
              accessibilityHint={
                editing.isActive
                  ? `Stops new products being filed under this ${noun}. Existing ones keep it.`
                  : `Makes this ${noun} available again.`
              }
            />
          )}
        </View>
      </Modal>

      {canCreate ? (
        <Fab
          label={`New ${noun}`}
          icon="add"
          onPress={() => open(null)}
          accessibilityHint={`Opens the form to add a ${noun}`}
        />
      ) : null}
    </View>
  );
}
