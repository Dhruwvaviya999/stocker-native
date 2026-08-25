import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable } from 'react-native';

import { Button, type ButtonProps } from '@/components/ui';
import { useThemeColors } from '@/lib/theme';

/**
 * The one way to offer scanning, everywhere it is offered.
 *
 * ONE ICON, ONE WORD, ONE COMPONENT. Five screens each rolling their own scan
 * affordance is how an app ends up with a barcode glyph here, a camera glyph
 * there and a "Scan item" next to a "Scan barcode" — and a person who has to
 * re-learn the same action per screen stops trusting that it is the same
 * action.
 *
 * `barcode-outline` and not `camera`: the camera is the mechanism, the barcode
 * is the intent, and a camera glyph in an inventory app reads as "take a
 * photo".
 */

const ICON: ButtonProps['leftIcon'] = 'barcode-outline';

export type ScanButtonProps = Omit<ButtonProps, 'leftIcon' | 'rightIcon' | 'label'> & {
  /** Overrides the label where "Scan" alone would be ambiguous. */
  label?: string;
};

export function ScanButton({ label = 'Scan', ...props }: ScanButtonProps) {
  return (
    <Button
      label={label}
      leftIcon={ICON}
      accessibilityHint="Opens the camera to scan a product barcode"
      {...props}
    />
  );
}

export interface ScanIconButtonProps {
  onPress: () => void;
  /** Named for what it will scan, since the glyph alone says only "barcode". */
  accessibilityLabel?: string;
}

/**
 * The header-bar form, for screens whose header already owns the top-right slot.
 *
 * A bare `Pressable` rather than the design system's `IconButton` so it matches
 * the header actions already on the inventory and product screens, which are
 * hand-rolled 44pt pressables — a different treatment beside them would read as
 * a different kind of control.
 */
export function ScanIconButton({
  onPress,
  accessibilityLabel = 'Scan barcode',
}: ScanIconButtonProps) {
  const colors = useThemeColors();

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint="Opens the camera to scan a product barcode"
      className="h-touch-min w-touch-min items-center justify-center rounded-full active:bg-surface-secondary"
    >
      <Ionicons name={ICON} size={22} color={colors.foreground} />
    </Pressable>
  );
}
