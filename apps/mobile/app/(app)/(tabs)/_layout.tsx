import Ionicons from '@expo/vector-icons/Ionicons';
import { Redirect, Tabs } from 'expo-router';
import { StyleSheet, View, type ColorValue } from 'react-native';

import type { IoniconName } from '@/components/ui';
import { typography } from '@/constants/theme';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { useActiveCompanyId } from '@/store/company-store';

const TAB_ICON_SIZE = 22;

interface TabIconProps {
  name: IoniconName;
  focused: boolean;
  color: ColorValue;
}

/**
 * The icon, sitting in a tinted pill when its tab is the current one.
 *
 * Colour alone was the only active signal before, and a red-versus-grey glyph
 * is a weak cue in sunlight on a shop floor. The pill is a shape difference,
 * which survives a dim screen and colour-blindness alike.
 */
function TabIcon({ name, focused, color }: TabIconProps) {
  return (
    <View
      className={cn(
        'h-7 w-12 items-center justify-center rounded-full',
        focused && 'bg-primary-subtle',
      )}
    >
      <Ionicons name={name} size={TAB_ICON_SIZE} color={color} />
    </View>
  );
}

/**
 * The tabs are the company-scoped half of the app, so this layout is also the
 * company gate.
 *
 * It only ever pushes in one direction — a user with no active company out to
 * the selector — and `select-company` never redirects back, so the two cannot
 * loop. Direct navigation to a tab route hits this same guard, which is why
 * there is no way to skip selection by deep link.
 *
 * `(app)/_layout` has already established that the user is authenticated and
 * that the session is no longer loading, so a null company here means "not
 * chosen", never "not known yet".
 */
export default function TabsLayout() {
  const activeCompanyId = useActiveCompanyId();

  // The tab bar is a native surface, so it takes raw colour values rather than
  // classes — this is the sanctioned escape hatch from the semantic classes.
  const colors = useThemeColors();

  if (activeCompanyId === null) {
    return <Redirect href="/select-company" />;
  }

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.subtle,
        tabBarStyle: {
          backgroundColor: colors.surface,
          borderTopColor: colors.border,
          borderTopWidth: StyleSheet.hairlineWidth,
          elevation: 0,
        },
        tabBarLabelStyle: {
          fontSize: typography.labelMd.fontSize,
          fontWeight: typography.labelMd.fontWeight,
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Overview',
          tabBarIcon: ({ color, focused }) => (
            <TabIcon name={focused ? 'home' : 'home-outline'} focused={focused} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="products"
        options={{
          title: 'Products',
          tabBarIcon: ({ color, focused }) => (
            <TabIcon name={focused ? 'cube' : 'cube-outline'} focused={focused} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="inventory"
        options={{
          title: 'Inventory',
          tabBarIcon: ({ color, focused }) => (
            <TabIcon
              name={focused ? 'file-tray-full' : 'file-tray-full-outline'}
              focused={focused}
              color={color}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="purchases"
        options={{
          title: 'Purchases',
          tabBarIcon: ({ color, focused }) => (
            <TabIcon
              name={focused ? 'receipt' : 'receipt-outline'}
              focused={focused}
              color={color}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="sales"
        options={{
          title: 'Sales',
          tabBarIcon: ({ color, focused }) => (
            <TabIcon name={focused ? 'cart' : 'cart-outline'} focused={focused} color={color} />
          ),
        }}
      />
      {/*
        Off the bar, not gone. Seven tabs on a phone gives each one about fifty
        density-independent pixels, which is under the minimum touch target — and
        of the seven, the component gallery is the one nobody selling shoes needs
        in their thumb's reach. It keeps its route and is reachable from Settings.
      */}
      <Tabs.Screen name="design-system" options={{ href: null, title: 'Components' }} />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          tabBarIcon: ({ color, focused }) => (
            <TabIcon
              name={focused ? 'settings' : 'settings-outline'}
              focused={focused}
              color={color}
            />
          ),
        }}
      />
    </Tabs>
  );
}
