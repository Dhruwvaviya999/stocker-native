import Ionicons from '@expo/vector-icons/Ionicons';
import Constants from 'expo-constants';
import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';

import { Header, Screen } from '@/components/layout';
import { Card, Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { env } from '@/lib/env';
import { useTheme, useThemeColors, type ThemeMode } from '@/lib/theme';

const THEME_OPTIONS: readonly { mode: ThemeMode; label: string; description: string }[] = [
  { mode: 'light', label: 'Light', description: 'Always use the light palette' },
  { mode: 'dark', label: 'Dark', description: 'Always use the dark palette' },
  { mode: 'system', label: 'System', description: 'Follow the device appearance setting' },
];

interface SectionProps {
  title: string;
  footnote?: string;
  children: ReactNode;
}

function Section({ title, footnote, children }: SectionProps) {
  return (
    <View className="gap-3">
      <Text variant="label" tone="muted" weight="semibold" className="uppercase">
        {title}
      </Text>
      {children}
      {footnote ? (
        <Text variant="caption" tone="subtle">
          {footnote}
        </Text>
      ) : null}
    </View>
  );
}

interface ThemeOptionRowProps {
  label: string;
  description: string;
  selected: boolean;
  divided: boolean;
  onPress: () => void;
}

function ThemeOptionRow({ label, description, selected, divided, onPress }: ThemeOptionRowProps) {
  const colors = useThemeColors();

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityHint={description}
      accessibilityState={{ selected, checked: selected }}
      className={cn(
        'min-h-touch-min flex-row items-center justify-between gap-4 px-4 py-3',
        'active:bg-surface-secondary',
        divided && 'border-t border-border',
      )}
    >
      <View className="flex-1 gap-0.5">
        <Text variant="body" weight="medium">
          {label}
        </Text>
        <Text variant="caption" tone="subtle">
          {description}
        </Text>
      </View>
      {selected ? <Ionicons name="checkmark" size={20} color={colors.primary} /> : null}
    </Pressable>
  );
}

interface InfoRowProps {
  label: string;
  value: string;
  divided: boolean;
}

function InfoRow({ label, value, divided }: InfoRowProps) {
  return (
    <View
      className={cn(
        'flex-row items-start justify-between gap-4 px-4 py-3',
        divided && 'border-t border-border',
      )}
    >
      <Text variant="bodySm" tone="muted">
        {label}
      </Text>
      <Text variant="bodySm" weight="medium" className="flex-1 text-right" selectable>
        {value}
      </Text>
    </View>
  );
}

export default function SettingsScreen() {
  const { mode, setMode } = useTheme();

  // `expoConfig` is null in a few runtimes (bare builds, some web targets), so
  // both reads are optional rather than assumed.
  const appName = Constants.expoConfig?.name ?? 'Stocker';
  const appVersion = Constants.expoConfig?.version ?? 'unknown';

  return (
    <Screen scroll padded>
      <Header large title="Settings" subtitle="Appearance and build information" />

      <View className="gap-6 pb-6">
        <Section
          title="Appearance"
          footnote="System follows the device setting and updates without a restart."
        >
          <Card variant="outlined" padding="none" className="overflow-hidden">
            <View accessibilityRole="radiogroup">
              {THEME_OPTIONS.map((option, index) => (
                <ThemeOptionRow
                  key={option.mode}
                  label={option.label}
                  description={option.description}
                  selected={mode === option.mode}
                  divided={index > 0}
                  onPress={() => setMode(option.mode)}
                />
              ))}
            </View>
          </Card>
        </Section>

        <Section
          title="About"
          footnote="The API base URL is baked in at build time; it is shown here to make misconfiguration obvious."
        >
          <Card variant="outlined" padding="none" className="overflow-hidden">
            <InfoRow label="Application" value={appName} divided={false} />
            <InfoRow label="Version" value={appVersion} divided />
            <InfoRow label="API base URL" value={env.apiUrl} divided />
          </Card>
        </Section>
      </View>
    </Screen>
  );
}
