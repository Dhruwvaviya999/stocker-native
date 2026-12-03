import type { ReactNode } from 'react';
import { useState } from 'react';
import { useRouter } from 'expo-router';
import { useForm } from 'react-hook-form';
import { View } from 'react-native';

import {
  EmptyState,
  ErrorState,
  LoadingState,
  ListSkeleton,
  Skeleton,
  OfflineBanner,
  OfflineEmptyState,
  RefreshNotice,
  StaleNotice,
  SuccessState,
  UnknownResultNotice,
  useToast,
} from '@/components/feedback';
import { DateRangeCalendar, Field, FormField, SearchInput, TextInput } from '@/components/form';
import { Header, Screen } from '@/components/layout';
import { BottomSheet, ConfirmDialog, Modal } from '@/components/overlay';
import {
  Avatar,
  Badge,
  Button,
  Card,
  Chip,
  Divider,
  Fab,
  FAB_CLEARANCE,
  IconButton,
  Pressable,
  RadioMark,
  SegmentedButtons,
  Switch,
  Text,
  ToggleRow,
} from '@/components/ui';
import { INITIAL_NETWORK_STATUS } from '@/lib/network';
import { emailSchema, nonNegativeInt, requiredString, z, zodResolver } from '@/lib/validation';

/** Demo schema for the form section — deliberately generic, not a business model. */
const demoSchema = z.object({
  reference: requiredString('Reference'),
  quantity: nonNegativeInt('Quantity'),
  email: emailSchema,
});

/**
 * A text input always hands back a string, while the schema coerces `quantity`
 * to a number — so the form's input and output types genuinely differ and
 * `useForm` has to be told both.
 */
type DemoInput = z.input<typeof demoSchema>;
type DemoValues = z.output<typeof demoSchema>;

/**
 * Proves the whole validation stack works together: zod schema -> zodResolver
 * -> React Hook Form -> the design system's FormField, with errors rendering in
 * the same chrome as every other input.
 */
function ValidationDemo() {
  const [parsed, setParsed] = useState<DemoValues | null>(null);
  const { control, handleSubmit } = useForm<DemoInput, unknown, DemoValues>({
    resolver: zodResolver(demoSchema),
    // Validate once a field has been visited, rather than on the first keystroke.
    mode: 'onTouched',
    defaultValues: { reference: '', quantity: '', email: '' },
  });

  return (
    <Card variant="outlined" padding="lg" className="gap-5">
      <FormField
        required
        control={control}
        name="reference"
        label="Reference"
        placeholder="PO-1042"
        autoCapitalize="characters"
      />
      <FormField
        required
        control={control}
        name="quantity"
        label="Quantity"
        placeholder="0"
        hint="Whole units, zero or more."
        keyboardType="number-pad"
      />
      <FormField
        required
        control={control}
        name="email"
        label="Notify"
        placeholder="you@example.com"
        leftIcon="mail-outline"
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
      />
      <Button
        fullWidth
        label="Validate"
        onPress={handleSubmit((values) => {
          setParsed(values);
        })}
      />
      {parsed ? (
        <Text variant="caption" tone="success">
          Parsed to {JSON.stringify(parsed)} — note quantity is a number, not a string.
        </Text>
      ) : null}
    </Card>
  );
}

interface SectionProps {
  title: string;
  description?: string;
  children: ReactNode;
}

function Section({ title, description, children }: SectionProps) {
  return (
    <View className="gap-3">
      <View className="gap-1">
        <Text variant="label" tone="muted" weight="semibold" className="uppercase">
          {title}
        </Text>
        {description ? (
          <Text variant="caption" tone="subtle">
            {description}
          </Text>
        ) : null}
      </View>
      {children}
    </View>
  );
}

function GroupLabel({ children }: { children: ReactNode }) {
  return (
    <Text variant="caption" tone="subtle" weight="medium">
      {children}
    </Text>
  );
}

function Row({ children }: { children: ReactNode }) {
  return <View className="flex-row flex-wrap items-center gap-3">{children}</View>;
}

const UNIT_DEMO = [
  { value: 'PAIR', label: 'Pair' },
  { value: 'PIECE', label: 'Piece' },
  { value: 'BOX', label: 'Box' },
] as const;

const STATUS_DEMO = [
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
  { value: 'all', label: 'All' },
] as const;

const DIRECTION_DEMO = [
  { value: 0, label: 'Shop → Godown' },
  { value: 1, label: 'Godown → Shop' },
] as const;

const SORT_DEMO = [
  { value: 'subtotal', label: 'Subtotal', accessibilityLabel: 'Sort by subtotal' },
  { value: 'orders', label: 'Orders', accessibilityLabel: 'Sort by orders' },
  { value: 'units', label: 'Units', accessibilityLabel: 'Sort by units' },
] as const;

export default function DesignSystemScreen() {
  const router = useRouter();
  const [lastAction, setLastAction] = useState<string | null>(null);
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [warehouse, setWarehouse] = useState('');
  const [prefix, setPrefix] = useState('STK-');
  // Seeded with an invalid address so the error state is visible on first paint,
  // and clears itself as soon as the value becomes valid.
  const [email, setEmail] = useState('ops@stocker');
  const [password, setPassword] = useState('');
  /*
   * A fixed sample time, captured once.
   *
   * `Date.now()` in the render body is an impure call — it would produce a
   * different value on every render and, on this screen, a "last updated" label
   * that ticked forward while nothing had been updated at all.
   */
  const [sampleUpdatedAt] = useState(() => Date.now() - 12 * 60_000);
  const [modalVisible, setModalVisible] = useState(false);
  const [confirmVisible, setConfirmVisible] = useState(false);
  const [sheetVisible, setSheetVisible] = useState(false);
  const [places, setPlaces] = useState<ReadonlySet<string>>(() => new Set(['Shop']));
  const [unit, setUnit] = useState<(typeof UNIT_DEMO)[number]['value']>('PAIR');
  const [status, setStatus] = useState<(typeof STATUS_DEMO)[number]['value']>('active');
  const [direction, setDirection] = useState<(typeof DIRECTION_DEMO)[number]['value']>(0);
  const [sort, setSort] = useState<(typeof SORT_DEMO)[number]['value']>('subtotal');
  const [alerts, setAlerts] = useState(true);
  const [lowStock, setLowStock] = useState(false);
  const [radioPick, setRadioPick] = useState('Shop');
  const [rangeStart, setRangeStart] = useState<Date | null>(null);
  const [rangeEnd, setRangeEnd] = useState<Date | null>(null);

  // Uses the shared schema rather than a local regex, so there is exactly one
  // definition of "a valid email address" in the app.
  const emailError =
    email.length > 0 && !emailSchema.safeParse(email).success
      ? 'Enter a valid email address.'
      : undefined;

  return (
    <>
      <Screen scroll padded>
        <Header title="Components" onBack={() => router.back()} />

        {/* Bottom padding clears the floating action button demonstrated below. */}
        <View className="gap-6" style={{ paddingBottom: FAB_CLEARANCE }}>
          <Section
            title="Typography"
            description="One ramp, used everywhere. Size, weight and tone are the only levers."
          >
            <Card variant="outlined" padding="lg" className="gap-3">
              <Text variant="display">Display 28</Text>
              <Text variant="title">Title 22</Text>
              <Text variant="heading">Heading 16</Text>
              <Text variant="subheading">Subheading 14</Text>
              <Text variant="body">Body 16 — the default reading size for content.</Text>
              <Text variant="bodySm">Body small 14 — secondary copy and descriptions.</Text>
              <Text variant="label">Label 14 — form labels and section headers.</Text>
              <Text variant="caption">Caption 12 — timestamps and helper text.</Text>
            </Card>

            <Card variant="outlined" padding="lg" className="gap-3">
              <GroupLabel>Tones</GroupLabel>
              <Text variant="bodySm">Default</Text>
              <Text variant="bodySm" tone="muted">
                Muted
              </Text>
              <Text variant="bodySm" tone="subtle">
                Subtle
              </Text>
              <Text variant="bodySm" tone="primary">
                Primary
              </Text>
              <Text variant="bodySm" tone="info">
                Info
              </Text>
              <Text variant="bodySm" tone="success">
                Success
              </Text>
              <Text variant="bodySm" tone="warning">
                Warning
              </Text>
              <Text variant="bodySm" tone="destructive">
                Destructive
              </Text>
              <View className="self-start rounded-sm bg-primary px-2 py-1">
                <Text variant="bodySm" tone="inverse">
                  Inverse, on a primary surface
                </Text>
              </View>
              <View className="self-start rounded-sm bg-primary-subtle px-2 py-1">
                <Text variant="bodySm" tone="onPrimarySubtle">
                  On primary subtle, on the tonal fill
                </Text>
              </View>

              <Divider />

              <GroupLabel>Weights</GroupLabel>
              <Row>
                <Text weight="regular">Regular</Text>
                <Text weight="medium">Medium</Text>
                <Text weight="semibold">Semibold</Text>
                <Text weight="bold">Bold</Text>
              </Row>
            </Card>
          </Section>

          <Section title="Buttons" description="Press any button to confirm handlers are wired.">
            <Card variant="outlined" padding="lg" className="gap-4">
              <GroupLabel>Variants</GroupLabel>
              <Row>
                <Button label="Primary" onPress={() => setLastAction('Primary')} />
                <Button
                  label="Secondary"
                  variant="secondary"
                  onPress={() => setLastAction('Secondary')}
                />
                <Button
                  label="Outline"
                  variant="outline"
                  onPress={() => setLastAction('Outline')}
                />
                <Button label="Ghost" variant="ghost" onPress={() => setLastAction('Ghost')} />
                <Button
                  label="Destructive"
                  variant="destructive"
                  onPress={() => setLastAction('Destructive')}
                  accessibilityHint="Demonstrates the destructive variant. Nothing is deleted."
                />
              </Row>

              <Divider />

              <GroupLabel>Sizes</GroupLabel>
              <Row>
                <Button label="Small" size="sm" onPress={() => setLastAction('Small')} />
                <Button label="Medium" size="md" onPress={() => setLastAction('Medium')} />
                <Button label="Large" size="lg" onPress={() => setLastAction('Large')} />
              </Row>

              <Divider />

              <GroupLabel>States</GroupLabel>
              <Row>
                <Button label="Loading" loading />
                <Button label="Disabled" disabled />
                <Button label="Secondary loading" variant="secondary" loading />
                <Button label="Outline disabled" variant="outline" disabled />
                <Button label="Destructive loading" variant="destructive" loading />
              </Row>

              <Divider />

              <GroupLabel>Icons and width</GroupLabel>
              <Row>
                <Button label="Add item" leftIcon="add" onPress={() => setLastAction('Add item')} />
                <Button
                  label="Continue"
                  variant="outline"
                  rightIcon="arrow-forward"
                  onPress={() => setLastAction('Continue')}
                />
              </Row>
              <Button
                fullWidth
                label="Full width primary"
                leftIcon="cube-outline"
                onPress={() => setLastAction('Full width primary')}
              />

              <Text variant="caption" tone="subtle">
                {lastAction === null ? 'Nothing pressed yet.' : `Last pressed: ${lastAction}`}
              </Text>
            </Card>
          </Section>

          <Section
            title="Icon buttons"
            description="Icon-only controls always carry an accessibility label."
          >
            <Card variant="outlined" padding="lg" className="gap-4">
              <GroupLabel>Variants</GroupLabel>
              <Row>
                <IconButton
                  icon="search-outline"
                  accessibilityLabel="Search"
                  variant="ghost"
                  onPress={() => setLastAction('Search icon button')}
                />
                <IconButton
                  icon="filter-outline"
                  accessibilityLabel="Filter results"
                  variant="outline"
                  onPress={() => setLastAction('Filter icon button')}
                />
                <IconButton
                  icon="add"
                  accessibilityLabel="Add item"
                  variant="solid"
                  onPress={() => setLastAction('Add icon button')}
                />
                <IconButton
                  icon="trash-outline"
                  accessibilityLabel="Delete item"
                  variant="destructive"
                  onPress={() => setLastAction('Delete icon button')}
                />
              </Row>

              <Divider />

              <GroupLabel>Sizes and states</GroupLabel>
              <Row>
                <IconButton
                  icon="create-outline"
                  accessibilityLabel="Edit, small"
                  variant="outline"
                  size="sm"
                />
                <IconButton
                  icon="create-outline"
                  accessibilityLabel="Edit, medium"
                  variant="outline"
                  size="md"
                />
                <IconButton
                  icon="create-outline"
                  accessibilityLabel="Edit, large"
                  variant="outline"
                  size="lg"
                />
                <IconButton icon="refresh" accessibilityLabel="Refreshing" loading />
                <IconButton icon="copy-outline" accessibilityLabel="Copy, disabled" disabled />
              </Row>
            </Card>
          </Section>

          <Section
            title="Date range"
            description="The custom period of a report: tap the first day, then the last."
          >
            <Card variant="outlined" padding="lg">
              <DateRangeCalendar
                start={rangeStart}
                end={rangeEnd}
                maxDate={new Date(sampleUpdatedAt)}
                onChange={(start, end) => {
                  setRangeStart(start);
                  setRangeEnd(end);
                }}
              />
            </Card>
          </Section>

          <Section title="Inputs">
            <Card variant="outlined" padding="lg" className="gap-5">
              <TextInput
                label="Warehouse name"
                placeholder="Central depot"
                value={warehouse}
                onChangeText={setWarehouse}
              />
              <TextInput
                label="SKU prefix"
                hint="Prepended to every generated label."
                leftIcon="barcode-outline"
                value={prefix}
                onChangeText={setPrefix}
                autoCapitalize="characters"
              />
              <TextInput
                required
                label="Contact email"
                placeholder="you@example.com"
                leftIcon="mail-outline"
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                value={email}
                onChangeText={setEmail}
                error={emailError}
              />
              <TextInput
                required
                secure
                label="Password"
                placeholder="Enter a password"
                leftIcon="lock-closed-outline"
                value={password}
                onChangeText={setPassword}
              />
              <TextInput
                label="Selling price"
                prefix="₹"
                keyboardType="decimal-pad"
                defaultValue="1499.00"
                hint="A prefix shows once the label has floated."
              />
              <TextInput label="Notes" multiline defaultValue="Three lines before it scrolls." />
              <TextInput
                label="Read only"
                value="Locked while a sync is running"
                editable={false}
                hint="Disabled inputs stay legible but cannot be focused."
              />
              <Field
                label="Custom control"
                hint="Field supplies the label, hint and error slots for anything that is not a text input."
              >
                <View className="min-h-touch-min justify-center rounded-xs border border-border bg-surface-secondary px-3">
                  <Text variant="body" tone="muted">
                    Any child can live inside a Field
                  </Text>
                </View>
              </Field>
            </Card>

            <Card variant="outlined" padding="lg" className="gap-3">
              <GroupLabel>Search</GroupLabel>
              <SearchInput
                value={search}
                onChangeText={setSearch}
                filter={{ onPress: () => setLastAction('Filter'), activeCount: 2 }}
                placeholder="Search components"
                onClear={() => setSearch('')}
              />
              <Text variant="caption" tone="subtle">
                {search.length === 0
                  ? 'Type to reveal the clear affordance.'
                  : `Query "${search}" — ${search.length} characters`}
              </Text>
            </Card>
          </Section>

          <Section
            title="Form validation"
            description="React Hook Form + Zod, wired through FormField. Submit with empty or invalid values to see the errors."
          >
            <ValidationDemo />
          </Section>

          <Section title="Badges">
            <Card variant="outlined" padding="lg" className="gap-4">
              <GroupLabel>Tones</GroupLabel>
              <Row>
                <Badge label="Neutral" />
                <Badge label="Primary" tone="primary" />
                <Badge label="Info" tone="info" />
                <Badge label="Success" tone="success" />
                <Badge label="Warning" tone="warning" />
                <Badge label="Destructive" tone="destructive" />
              </Row>

              <Divider />

              <GroupLabel>Sizes and icons</GroupLabel>
              <Row>
                <Badge label="Small" tone="primary" size="sm" />
                <Badge label="Medium" tone="primary" size="md" />
                <Badge label="In stock" tone="success" icon="checkmark-circle" />
                <Badge label="Offline" tone="destructive" icon="cloud-offline-outline" />
              </Row>
            </Card>
          </Section>

          <Section
            title="Chips and segmented buttons"
            description="Chips filter a list and combine freely; segmented buttons pick exactly one option. A selected chip or segment shows a checkmark, so the state reads in shape as well as colour."
          >
            <Card variant="outlined" padding="lg" className="gap-4">
              <GroupLabel>Filter chips</GroupLabel>
              <Row>
                {['Shop', 'Godown'].map((place) => (
                  <Chip
                    key={place}
                    label={place}
                    icon="business-outline"
                    selected={places.has(place)}
                    onPress={() =>
                      setPlaces((current) => {
                        const next = new Set(current);
                        if (next.has(place)) next.delete(place);
                        else next.add(place);
                        return next;
                      })
                    }
                  />
                ))}
                <Chip label="Disabled" selected={false} disabled onPress={() => undefined} />
              </Row>

              <Divider />

              <GroupLabel>Radio chips, one of a set</GroupLabel>
              <Row>
                {UNIT_DEMO.map((option) => (
                  <Chip
                    key={option.value}
                    role="radio"
                    label={option.label}
                    selected={unit === option.value}
                    onPress={() => setUnit(option.value)}
                  />
                ))}
              </Row>

              <Divider />

              <GroupLabel>Segmented buttons</GroupLabel>
              <SegmentedButtons options={STATUS_DEMO} value={status} onChange={setStatus} />
              <SegmentedButtons
                role="radio"
                options={DIRECTION_DEMO}
                value={direction}
                onChange={setDirection}
              />
              <SegmentedButtons
                width="hug"
                size="sm"
                options={SORT_DEMO}
                value={sort}
                onChange={setSort}
              />
            </Card>
          </Section>

          <Section title="Switches and radios">
            <Card variant="outlined" padding="lg" className="gap-2">
              <GroupLabel>Switch</GroupLabel>
              <ToggleRow label="Push notifications" value={alerts} onValueChange={setAlerts} />
              <ToggleRow
                label="Low stock"
                value={lowStock}
                onValueChange={setLowStock}
                disabled={!alerts}
              />
              <Row>
                <Switch value={alerts} onValueChange={setAlerts} accessibilityLabel="Bare switch" />
              </Row>

              <Divider />

              <GroupLabel>Radio list</GroupLabel>
              {['Shop', 'Godown'].map((place) => (
                <Pressable
                  key={place}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: radioPick === place }}
                  onPress={() => setRadioPick(place)}
                  className="min-h-touch-min flex-row items-center gap-4 rounded-md px-2 active:bg-surface-secondary"
                >
                  <RadioMark selected={radioPick === place} />
                  <Text variant="body">{place}</Text>
                </Pressable>
              ))}
            </Card>
          </Section>

          <Section
            title="Cards"
            description="Borders and spacing carry the hierarchy; only KPI tiles are elevated."
          >
            <View className="gap-3">
              <Card variant="elevated" padding="md" className="gap-1">
                <Text variant="subheading">Elevated</Text>
                <Text variant="bodySm" tone="muted">
                  A single, very subtle lift. Reserved for KPI tiles: a few headline figures.
                </Text>
              </Card>
              <Card variant="outlined" padding="md" className="gap-1">
                <Text variant="subheading">Outlined</Text>
                <Text variant="bodySm" tone="muted">
                  The default. A hairline border and nothing else.
                </Text>
              </Card>
              <Card variant="flat" padding="md" className="gap-1">
                <Text variant="subheading">Flat</Text>
                <Text variant="bodySm" tone="muted">
                  A tinted surface with no border, for grouping inside a card.
                </Text>
              </Card>
              <Card
                variant="outlined"
                padding="md"
                className="gap-1"
                onPress={() => setLastAction('Pressable card')}
              >
                <Text variant="subheading">Pressable</Text>
                <Text variant="bodySm" tone="muted">
                  Adding onPress turns the card into a Pressable with a visible pressed state.
                </Text>
              </Card>

              <View className="flex-row gap-3">
                <Card variant="outlined" padding="sm" className="flex-1">
                  <Text variant="caption" tone="muted">
                    padding sm
                  </Text>
                </Card>
                <Card variant="outlined" padding="md" className="flex-1">
                  <Text variant="caption" tone="muted">
                    padding md
                  </Text>
                </Card>
                <Card variant="outlined" padding="lg" className="flex-1">
                  <Text variant="caption" tone="muted">
                    padding lg
                  </Text>
                </Card>
              </View>
            </View>
          </Section>

          <Section title="Avatar">
            <Card variant="outlined" padding="lg" className="gap-4">
              <Row>
                <Avatar name="Ada Lovelace" size="xs" />
                <Avatar name="Ada Lovelace" size="sm" />
                <Avatar name="Ada Lovelace" size="md" />
                <Avatar name="Ada Lovelace" size="lg" />
              </Row>
              <Divider />
              <Row>
                <Avatar name="Stocker Operations" size="md" />
                <Avatar size="md" />
              </Row>
              <Text variant="caption" tone="subtle">
                Falls back to initials, then to a neutral placeholder.
              </Text>
            </Card>
          </Section>

          <Section title="Divider and skeleton">
            <Card variant="outlined" padding="lg" className="gap-4">
              <GroupLabel>Horizontal</GroupLabel>
              <Divider />
              <GroupLabel>Inset</GroupLabel>
              <Divider inset />
              <GroupLabel>Vertical</GroupLabel>
              <View className="h-8 flex-row items-center gap-4">
                <Text variant="bodySm" tone="muted">
                  Before
                </Text>
                <Divider orientation="vertical" />
                <Text variant="bodySm" tone="muted">
                  After
                </Text>
              </View>
            </Card>

            <Card variant="outlined" padding="lg" className="gap-4">
              <View className="flex-row items-center gap-3">
                <Skeleton className="h-10 w-10 rounded-full" />
                <View className="flex-1 gap-2">
                  <Skeleton className="h-4 w-1/2 rounded-xs" />
                  <Skeleton className="h-3 w-3/4 rounded-xs" />
                </View>
              </View>
              <Skeleton className="h-24 w-full rounded-md" />
            </Card>

            {/*
              The list skeleton, which is what every major list now shows while
              it loads. It draws the SHAPE of the rows that are coming rather
              than a spinner in the middle of an empty area — so the first row
              lands where the eye is already looking.
            */}
            <Card variant="outlined" padding="none" className="overflow-hidden">
              <ListSkeleton label="Loading example rows" rows={3} variant="card" />
            </Card>
            <Card variant="outlined" padding="none" className="overflow-hidden">
              <ListSkeleton label="Loading compact rows" rows={3} variant="row" />
            </Card>
          </Section>

          {/*
            ============ STATUS SEMANTICS ============
            The same five tones carry every status in the app, and the mapping is
            deliberate rather than per-screen: neutral while a document is only a
            draft, info once it is a live commitment, warning while it needs
            somebody's attention, success when it is complete, destructive when
            it was undone. Never primary: the brand ink is for actions and
            selection, and a status is neither.

            A status that means the same thing in two domains has to LOOK the
            same in both — a purchase order and a sale both start as a DRAFT, and
            a person moving between the two screens should not have to relearn
            the colour.
            ==========================================
          */}
          <Section title="Status semantics">
            <Card variant="outlined" padding="lg" className="gap-4">
              {(
                [
                  ['Draft, not yet committed', ['DRAFT'], 'neutral'],
                  ['Live commitment', ['PENDING', 'CONFIRMED'], 'info'],
                  ['Needs attention', ['PARTIAL', 'LOW', 'RETURNED'], 'warning'],
                  ['Complete', ['RECEIVED', 'FULFILLED', 'NORMAL'], 'success'],
                  ['Undone or empty', ['CANCELLED', 'OUT_OF_STOCK'], 'destructive'],
                ] as const
              ).map(([meaning, labels, tone]) => (
                <View key={meaning} className="gap-2">
                  <Text variant="label" tone="muted" weight="medium">
                    {meaning}
                  </Text>
                  <View className="flex-row flex-wrap gap-2">
                    {labels.map((label) => (
                      <Badge key={label} label={label} tone={tone} />
                    ))}
                  </View>
                </View>
              ))}

              {/*
                The rule that makes the tones safe to rely on: the WORDS carry
                the status, and the tone only reinforces it. Nothing in this app
                is distinguishable by colour alone.
              */}
              <Text variant="caption" tone="subtle">
                Every badge states its status in words. The tone reinforces the meaning; it never
                carries it alone.
              </Text>
            </Card>
          </Section>

          <Section title="Feedback states">
            <View className="gap-3">
              <Card variant="outlined" padding="lg">
                <LoadingState label="Loading" />
              </Card>
              <Card variant="outlined" padding="lg">
                <LoadingState label="Inline, small" size="sm" />
              </Card>
              <Card variant="outlined" padding="lg">
                <EmptyState
                  icon="cube-outline"
                  title="No items yet"
                  actionLabel="Add the first item"
                  onAction={() => setLastAction('Empty state action')}
                />
              </Card>
              <Card variant="outlined" padding="lg">
                <ErrorState
                  title="Could not load items"
                  description="The request failed before it reached the server."
                  retryLabel="Try again"
                  onRetry={() => setLastAction('Error state retry')}
                />
              </Card>
              <Card variant="outlined" padding="lg">
                <SuccessState
                  title="Stock count saved"
                  description="The count has been recorded."
                  actionLabel="Done"
                  onAction={() => setLastAction('Success state action')}
                />
              </Card>
            </View>
          </Section>

          {/*
            Section 74: the reliability vocabulary, side by side.
            Every one of these is warning-toned rather than destructive — being
            offline is a state, not a failure, and a red panel for it teaches
            people to ignore red panels.
          */}
          <Section
            title="Reliability states"
            description="Offline, stale, unknown-result and recovery, in one place."
          >
            <View className="gap-4">
              <OfflineBanner
                status={{
                  ...INITIAL_NETWORK_STATUS,
                  state: 'offline',
                  isOnline: false,
                  isOffline: true,
                  fault: 'no-network',
                }}
              />
              <OfflineBanner
                status={{
                  ...INITIAL_NETWORK_STATUS,
                  state: 'reconnecting',
                  isOnline: false,
                  isReconnecting: true,
                  fault: 'api-unreachable',
                }}
              />

              <Card variant="outlined" padding="lg" className="gap-3">
                <StaleNotice updatedAt={sampleUpdatedAt} />
                <RefreshNotice message="You're offline. This is the last saved copy." />
                <RefreshNotice
                  tone="warning"
                  message="Stock changes are recorded on the server, so this needs a connection."
                />
              </Card>

              <Card variant="outlined" padding="lg">
                <UnknownResultNotice
                  operation="stock out"
                  advice="Your connection was interrupted before the server answered. Trying again is safe — this operation will not be recorded twice."
                  onRetry={() => setLastAction('Unknown result retry')}
                />
              </Card>

              <Card variant="outlined" padding="lg">
                <OfflineEmptyState onRetry={() => setLastAction('Offline empty state retry')} />
              </Card>
            </View>
          </Section>

          <Section title="Overlays">
            <Card variant="outlined" padding="lg" className="gap-3">
              <Button
                fullWidth
                variant="outline"
                label="Open modal"
                onPress={() => setModalVisible(true)}
              />
              <Button
                fullWidth
                variant="outline"
                label="Open bottom sheet"
                onPress={() => setSheetVisible(true)}
              />
              <Button
                fullWidth
                variant="outline"
                label="Open confirm dialog"
                onPress={() => setConfirmVisible(true)}
              />
              <Button
                fullWidth
                variant="outline"
                label="Show snackbar"
                onPress={() => toast.success('Product created', 'AB-101 is in the catalog')}
              />
            </Card>

            {/*
              What the confirmation is FOR, since the component cannot say it
              itself: the destructive actions in this app are recoverable —
              nothing is deleted — but recoverable is not free, and a full-width
              button at the bottom of a scrolling screen is where a thumb lands.
            */}
            <Text variant="caption" tone="subtle">
              Used for cancelling a sale or an order, removing a member, and deactivating a product,
              supplier or customer. Not for ordinary saves — a dialog on every action teaches people
              to dismiss dialogs.
            </Text>
          </Section>
        </View>
      </Screen>

      {/* Rendered outside Screen so neither overlay is laid out inside the scroll view. */}
      <ConfirmDialog
        visible={confirmVisible}
        title="Deactivate this supplier?"
        description="They stay on every past order and can be reactivated at any time. They will stop appearing when somebody raises a new purchase order."
        confirmLabel="Deactivate"
        cancelLabel="Keep active"
        onCancel={() => setConfirmVisible(false)}
        onConfirm={() => {
          setConfirmVisible(false);
          setLastAction('Confirm dialog confirmed');
        }}
      />

      <Modal
        visible={modalVisible}
        onClose={() => setModalVisible(false)}
        title="Confirm action"
        footer={
          <View className="flex-row gap-3">
            <Button
              className="flex-1"
              variant="ghost"
              label="Cancel"
              onPress={() => setModalVisible(false)}
            />
            <Button
              className="flex-1"
              label="Confirm"
              onPress={() => {
                setModalVisible(false);
                setLastAction('Modal confirmed');
              }}
            />
          </View>
        }
      >
        <Text variant="body" tone="muted">
          Modals sit above the screen, take a footer for their actions, and close on backdrop press.
        </Text>
      </Modal>

      <BottomSheet
        visible={sheetVisible}
        onClose={() => setSheetVisible(false)}
        title="Sheet actions"
      >
        <View className="gap-3">
          <Text variant="bodySm" tone="muted">
            Bottom sheets host short, contextual actions close to the thumb.
          </Text>
          <Button
            fullWidth
            label="Primary action"
            onPress={() => {
              setSheetVisible(false);
              setLastAction('Sheet primary action');
            }}
          />
          <Button
            fullWidth
            variant="ghost"
            label="Dismiss"
            onPress={() => setSheetVisible(false)}
          />
        </View>
      </BottomSheet>

      {/* A list screen's one create action, floating above the tab bar. */}
      <Fab label="New item" icon="add" aboveTabBar onPress={() => setLastAction('New item')} />
    </>
  );
}
