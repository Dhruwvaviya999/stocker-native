import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Easing, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '@/components/ui';
import { useThemeColors } from '@/lib/theme';
import { useNetworkStatus, type NetworkStatus } from '@/lib/network';

/**
 * What each fault says, and why it says it.
 *
 * The distinction the user actually needs is "is this me or is this them" —
 * something they can fix versus something they can only wait out. Three
 * sentences, no jargon, and none of them shaped like an error: being offline is
 * a state, not a failure, and a red bar would say otherwise.
 */
const MESSAGE: Record<NonNullable<NetworkStatus['fault']>, { title: string; icon: 'cloud-offline' | 'wifi' | 'sync' }> = {
  'no-network': { title: 'Offline · Showing saved information', icon: 'cloud-offline' },
  // Named differently from `no-network` on purpose: a device showing full Wi-Fi
  // bars while nothing loads is the single most confusing connectivity state,
  // and "no internet" is what tells somebody to check the router rather than
  // the phone.
  'no-internet': { title: 'No internet · Showing saved information', icon: 'wifi' },
  'api-unreachable': { title: "Can't reach Stocker · Trying again", icon: 'sync' },
};

const FADE_MS = 180;

export interface OfflineBannerProps {
  /** Overrides the live status. Used by tests and the design-system screen. */
  status?: NetworkStatus;
  /** Space to reserve above the text, for the status bar. */
  topInset?: number;
}

/**
 * The bar itself. Renders nothing while online.
 *
 * Normally used through {@link OfflineBannerHost}, which is what handles the
 * safe-area bookkeeping; this is exported separately so the design-system
 * screen can show all three states side by side.
 */
export function OfflineBanner({ status, topInset = 0 }: OfflineBannerProps) {
  const live = useNetworkStatus();
  const current = status ?? live;
  const colors = useThemeColors();

  const fault = current.fault;

  // `useState` with an initialiser rather than a ref, because the React compiler
  // rules forbid reading `ref.current` during render — and an Animated.Value is
  // exactly the kind of thing that must be created once and never recreated.
  const [opacity] = useState(() => new Animated.Value(fault === null ? 0 : 1));

  useEffect(() => {
    if (fault === null) return;

    let cancelled = false;
    // A bar that snaps in is read as an error; one that arrives over a fifth of
    // a second is read as a status. Skipped entirely when the user has asked
    // for less motion.
    void AccessibilityInfo.isReduceMotionEnabled().then((reduceMotion) => {
      if (cancelled) return;
      if (reduceMotion) {
        opacity.setValue(1);
        return;
      }
      opacity.setValue(0);
      Animated.timing(opacity, {
        toValue: 1,
        duration: FADE_MS,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }).start();
    });

    return () => {
      cancelled = true;
    };
  }, [fault, opacity]);

  if (fault === null) return null;

  const { title, icon } = MESSAGE[fault];

  return (
    <Animated.View
      style={{ opacity, paddingTop: topInset }}
      // `polite` rather than `assertive`: worth knowing, not worth interrupting
      // what the user is doing to announce.
      accessibilityLiveRegion="polite"
      accessible
      accessibilityLabel={title}
      className="bg-warning-subtle"
    >
      <View className="flex-row items-center justify-center gap-2 px-gutter py-2">
        <Ionicons name={icon} size={14} color={colors.warning} />
        <Text variant="caption" weight="medium" tone="warning" numberOfLines={1}>
          {title}
        </Text>
      </View>
    </Animated.View>
  );
}

export interface OfflineBannerHostProps {
  children: ReactNode;
}

/**
 * Wraps the app so the banner sits ABOVE everything without covering anything.
 *
 * The safe-area trick is the whole point of this component. Screens apply their
 * own top inset, so simply stacking a bar above them would leave the status-bar
 * gap counted twice and the content visibly jumping down. Instead the banner
 * claims the inset for itself and hands its children an inset of zero, so the
 * only movement is the height of the bar. While it is hidden the children are
 * handed the real insets, untouched.
 *
 * The element tree is the same in both states; only the banner's slot and the
 * inset value change. Returning the bare children while online and a wrapped
 * tree while offline changes the type of the root element, and React answers
 * that by unmounting and remounting everything below it — the navigator, every
 * open screen, a half-typed sale, the toast on screen — on every connectivity
 * change.
 *
 * Overlaying instead was the alternative, and it is worse: the top of the
 * screen is where the back button lives.
 */
export function OfflineBannerHost({ children }: OfflineBannerHostProps) {
  const insets = useSafeAreaInsets();
  const status = useNetworkStatus();
  const showing = status.fault !== null;

  return (
    <View className="flex-1 bg-background">
      {showing ? <OfflineBanner status={status} topInset={insets.top} /> : null}
      <SafeAreaInsetsContext.Provider value={showing ? { ...insets, top: 0 } : insets}>
        <View className="flex-1">{children}</View>
      </SafeAreaInsetsContext.Provider>
    </View>
  );
}
