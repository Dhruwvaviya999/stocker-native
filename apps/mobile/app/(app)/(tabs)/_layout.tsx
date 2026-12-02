import Ionicons from '@expo/vector-icons/Ionicons';
import { Redirect, Tabs, useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { useWindowDimensions, View, type ColorValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useSetSnackbarOffset } from '@/components/feedback';
import type { IoniconName } from '@/components/ui';
import { typography } from '@/constants/theme';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';
import { useActiveCompanyId } from '@/store/company-store';

/*
 * Material 3 navigation bar: 80dp tall, 24dp icons, and a 64 x 32 active
 * indicator pill. Six destinations on a 360dp phone leave each one 60dp, so
 * the pill narrows to fit its slot there and is the full 64 wherever it fits.
 */
const TAB_ICON_SIZE = 24;
const BAR_HEIGHT = 80;
const BAR_PADDING_TOP = 12;
const BAR_PADDING_BOTTOM = 12;
const PILL_HEIGHT = 32;
const PILL_MAX_WIDTH = 64;
/** Destinations on the bar (the component gallery has no tab). */
const VISIBLE_TABS = 6;
/** Air between neighbouring pills on the narrowest phones. */
const PILL_GAP = 4;

interface TabIconProps {
  name: IoniconName;
  focused: boolean;
  color: ColorValue;
  width: number;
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
function TabIcon({ name, focused, color, width }: TabIconProps) {
  return (
    <View
      style={{ width, height: PILL_HEIGHT }}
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
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const pillWidth = Math.min(PILL_MAX_WIDTH, Math.floor(windowWidth / VISIBLE_TABS) - PILL_GAP);

  // M3 puts a snackbar above the navigation bar, not over it: lift it by the
  // bar's height while the tabs are on screen, and drop it again once a
  // pushed screen covers them.
  const setSnackbarOffset = useSetSnackbarOffset();
  useFocusEffect(
    useCallback(() => {
      setSnackbarOffset(BAR_HEIGHT);
      return () => {
        setSnackbarOffset(0);
      };
    }, [setSnackbarOffset]),
  );

  if (activeCompanyId === null) {
    return <Redirect href="/select-company" />;
  }

  function icon(filled: IoniconName, outline: IoniconName) {
    return function renderTabIcon({ color, focused }: { color: ColorValue; focused: boolean }) {
      return (
        <TabIcon
          name={focused ? filled : outline}
          focused={focused}
          color={color}
          width={pillWidth}
        />
      );
    };
  }

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        // With the app shrunk above the keyboard (`KeyboardRoom`), the bar
        // would ride up on top of it; it steps aside while typing instead.
        tabBarHideOnKeyboard: true,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.muted,
        // M3: a surface with no divider and no shadow.
        tabBarStyle: {
          backgroundColor: colors.surface,
          borderTopWidth: 0,
          elevation: 0,
          height: BAR_HEIGHT + insets.bottom,
          paddingTop: BAR_PADDING_TOP,
          paddingBottom: BAR_PADDING_BOTTOM + insets.bottom,
        },
        tabBarItemStyle: { padding: 0 },
        tabBarLabelStyle: {
          fontSize: typography.labelMd.fontSize,
          lineHeight: typography.labelMd.lineHeight,
          fontWeight: typography.labelMd.fontWeight,
          marginTop: 4,
        },
        // The navigator's icon slot is narrower than the pill. Given the pill's
        // size, a label beside the icon (wide screens, phones in landscape)
        // starts clear of it, and one below it is centred under it.
        tabBarIconStyle: { width: pillWidth, height: PILL_HEIGHT },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Overview',
          tabBarIcon: icon('home', 'home-outline'),
        }}
      />
      <Tabs.Screen
        name="products"
        options={{
          title: 'Products',
          tabBarIcon: icon('cube', 'cube-outline'),
        }}
      />
      <Tabs.Screen
        name="inventory"
        options={{
          title: 'Inventory',
          tabBarIcon: icon('file-tray-full', 'file-tray-full-outline'),
        }}
      />
      <Tabs.Screen
        name="purchases"
        options={{
          title: 'Purchases',
          tabBarIcon: icon('receipt', 'receipt-outline'),
        }}
      />
      <Tabs.Screen
        name="sales"
        options={{
          title: 'Sales',
          tabBarIcon: icon('cart', 'cart-outline'),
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
          tabBarIcon: icon('settings', 'settings-outline'),
        }}
      />
    </Tabs>
  );
}
