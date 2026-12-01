import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState } from 'react';
import { Keyboard, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GUTTER } from '@/constants/theme';
import { useThemeColors } from '@/lib/theme';

import type { IoniconName } from './button';
import { Pressable } from './pressable';
import { Text } from './text';

const FAB_HEIGHT = 56;
const ICON_SIZE = 24;

/**
 * Bottom padding a list needs so its last row can scroll clear of the FAB:
 * the FAB's height, its offset from the edge and a gutter of air.
 */
export const FAB_CLEARANCE = FAB_HEIGHT + GUTTER * 2;

export interface FabProps {
  /** Visible label and accessible name, e.g. "New product". */
  label: string;
  icon: IoniconName;
  onPress: () => void;
  accessibilityHint?: string;
  /**
   * True on a tab screen: the tab bar below already clears the system gesture
   * area, so the FAB sits one gutter above it. Elsewhere it clears the inset too.
   */
  aboveTabBar?: boolean;
}

/**
 * Material 3 extended FAB: the one create action of a list screen, bottom
 * right where a thumb reaches it. Tonal (primary container) and labelled, so
 * it reads as "New product" rather than a bare plus sign.
 *
 * Render it as the last child of the screen's root view, which must be the
 * positioning parent (`flex-1`), and add FAB_CLEARANCE to the list's bottom
 * padding. It hides while the keyboard is up: floating above the keyboard it
 * would cover the results being searched for.
 */
export function Fab({ label, icon, onPress, accessibilityHint, aboveTabBar = false }: FabProps) {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardVisible();

  if (keyboardVisible) return null;

  return (
    /*
     * The FAB sits in a full-size layer that starts just below the top of the
     * screen. Screen readers order sibling views by position (top edge, then
     * left), so this layer — and the create action in it — is read right after
     * the header block and BEFORE the list, where the old header button was.
     * As the last child of an endless list it would never be reached by
     * swiping. The layer is real (`collapsable={false}`) so it is not flattened
     * away, and lets every touch outside the FAB through to the list below.
     */
    <View
      pointerEvents="box-none"
      collapsable={false}
      style={{ position: 'absolute', top: insets.top + 1, right: 0, bottom: 0, left: 0 }}
    >
      <Pressable
        onPress={onPress}
        ripple="primarySubtleForeground"
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={accessibilityHint}
        style={{ bottom: GUTTER + (aboveTabBar ? 0 : insets.bottom) }}
        // A minimum height, not a fixed one, so the label can grow with the
        // system text size instead of spilling out of the pill. px, not rem:
        // M3's 56 (FAB_HEIGHT) on native too, where rem is 14px.
        className="absolute right-gutter min-h-[56px] flex-row items-center gap-[12px] rounded-lg bg-primary-subtle py-[8px] pl-[16px] pr-[20px] shadow-md active:opacity-90"
      >
        <Ionicons name={icon} size={ICON_SIZE} color={colors.primarySubtleForeground} />
        <Text variant="body" weight="semibold" tone="onPrimarySubtle">
          {label}
        </Text>
      </Pressable>
    </View>
  );
}

function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', () => setVisible(true));
    const hidden = Keyboard.addListener('keyboardDidHide', () => setVisible(false));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);

  return visible;
}
