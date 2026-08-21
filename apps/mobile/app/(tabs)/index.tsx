import type { ReactNode } from 'react';
import { RefreshControl, View } from 'react-native';

import { Header, Screen } from '@/components/layout';
import { Card, Divider, Text } from '@/components/ui';
import { HealthCard, useHealth } from '@/features/health';
import { useThemeColors } from '@/lib/theme';

/**
 * What Phase 1 actually delivers. Deliberately prose, not metrics: there is no
 * inventory data yet and inventing some would make the screen a lie.
 */
const FOUNDATION_ITEMS = [
  {
    title: 'Navigation',
    description:
      'File-based routing with a three-tab shell, a shared header, and a not-found fallback.',
  },
  {
    title: 'Design system',
    description:
      'Semantic colour tokens, one type ramp, and light/dark themes that swap at the root.',
  },
  {
    title: 'Data layer',
    description:
      'A shared HTTP client, a React Query cache, and responses validated with zod before use.',
  },
] as const;

interface SectionProps {
  title: string;
  children: ReactNode;
}

function Section({ title, children }: SectionProps) {
  return (
    <View className="gap-3">
      <Text variant="label" tone="muted" weight="semibold" className="uppercase">
        {title}
      </Text>
      {children}
    </View>
  );
}

export default function OverviewScreen() {
  const colors = useThemeColors();
  // Shares the cache entry with HealthCard, so pulling to refresh updates the card.
  const { refetch, isRefetching } = useHealth();

  return (
    <Screen
      scroll
      padded
      refreshControl={
        <RefreshControl
          refreshing={isRefetching}
          onRefresh={() => {
            void refetch();
          }}
          tintColor={colors.muted}
          colors={[colors.primary]}
          progressBackgroundColor={colors.surface}
        />
      }
    >
      <Header
        large
        title="Overview"
        subtitle="Stocker foundation build. Pull down to re-check the API."
      />

      <View className="gap-6 pb-6">
        <Section title="System">
          <HealthCard />
        </Section>

        <Section title="Phase 1 foundation">
          <Card variant="outlined" padding="lg" className="gap-4">
            <Text variant="bodySm" tone="muted">
              This build wires the foundation only. No inventory features exist yet, so nothing
              below is simulated — the health card above is a real request to the API.
            </Text>

            <Divider />

            <View className="gap-4">
              {FOUNDATION_ITEMS.map((item) => (
                <View key={item.title} className="gap-1">
                  <Text variant="subheading">{item.title}</Text>
                  <Text variant="bodySm" tone="muted">
                    {item.description}
                  </Text>
                </View>
              ))}
            </View>
          </Card>
        </Section>
      </View>
    </Screen>
  );
}
