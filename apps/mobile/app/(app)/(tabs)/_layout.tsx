import Ionicons from '@expo/vector-icons/Ionicons';
import { Redirect, Tabs } from 'expo-router';
import { Platform, StyleSheet, View, type ColorValue } from 'react-native';

import type { IoniconName } from '@/components/ui';
import { typography } from '@/constants/theme';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { useActiveCompanyId } from '@/store/company-store';

const TAB_ICON_SIZE = 22;

/**
 * The active-tab pill's size, in dp.
 *
 * Numbers rather than `h-7 w-12` because the tab's icon slot is given the same
 * width (`tabBarIconStyle` below), and the two have to agree exactly. They are
 * what those classes rendered at, so the bar looks as it did: 1rem is 16px on
 * the web, and NativeWind inlines it as 14px on iOS and Android.
 */
const PILL = Platform.OS === 'web' ? { width: 48, height: 28 } : { width: 42, height: 24.5 };

interface TabIconProps {
  name: IoniconName;
  focused: boolean;
  color: ColorValue;
}

/**
 * The icon, sitting in a tinted pill when its tab is the current one.
 *
 * The pill is an extra, subtle shape cue. The current tab is already marked by
 * its glyph switching from outline to filled and by the violet tint; the pill
 * adds to those rather than replacing them. Its fill is faint against the bar
 * (about 1.29:1 in light mode, 1.76:1 in dark), so it must never become the
 * only cue.
 */
function TabIcon({ name, focused, color }: TabIconProps) {
  return (
    <View
      style={PILL}
      className={cn('items-center justify-center rounded-full', focused && 'bg-primary-subtle')}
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
        // The navigator's icon slot is 31dp wide (23 in the compact bar iOS uses
        // on a phone in landscape), narrower than the pill. Where the label sits
        // beside the icon (wide screens such as desktop web, and phones in
        // landscape) the pill ran under its first letters; at the pill's width
        // the label starts clear of it. With the label below the icon the slot
        // is centred, so that bar is unchanged.
        tabBarIconStyle: { width: PILL.width },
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
