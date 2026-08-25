import Ionicons from '@expo/vector-icons/Ionicons';
import { Redirect, Tabs } from 'expo-router';
import { StyleSheet } from 'react-native';

import { typography } from '@/constants/theme';
import { useThemeColors } from '@/lib/theme';
import { useActiveCompanyId } from '@/store/company-store';

const TAB_ICON_SIZE = 22;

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
          fontSize: typography.label.fontSize,
          fontWeight: typography.label.fontWeight,
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Overview',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons name={focused ? 'home' : 'home-outline'} size={TAB_ICON_SIZE} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="products"
        options={{
          title: 'Products',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons name={focused ? 'cube' : 'cube-outline'} size={TAB_ICON_SIZE} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="inventory"
        options={{
          title: 'Inventory',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons
              name={focused ? 'file-tray-full' : 'file-tray-full-outline'}
              size={TAB_ICON_SIZE}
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
            <Ionicons
              name={focused ? 'receipt' : 'receipt-outline'}
              size={TAB_ICON_SIZE}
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
            <Ionicons name={focused ? 'cart' : 'cart-outline'} size={TAB_ICON_SIZE} color={color} />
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
            <Ionicons
              name={focused ? 'settings' : 'settings-outline'}
              size={TAB_ICON_SIZE}
              color={color}
            />
          ),
        }}
      />
    </Tabs>
  );
}
