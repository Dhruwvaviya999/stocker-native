import Ionicons from '@expo/vector-icons/Ionicons';
import { View } from 'react-native';

import { Button, Text, type IoniconName } from '@/components/ui';
import { useThemeColors } from '@/lib/theme';

import { Modal } from './modal';

const ICON_SIZE = 22;

export interface ConfirmDialogProps {
  visible: boolean;
  /** What is about to happen, as a short sentence: "Cancel this sale?" */
  title: string;
  /**
   * What it MEANS — the consequence, and whether it can be undone.
   *
   * Required, not optional. A dialog that only asks "Are you sure?" moves the
   * decision without informing it: the person taps confirm because they already
   * decided, and learns what it did afterwards.
   */
  description: string;
  /** The verb, not "OK". "Cancel sale", "Remove member", "Deactivate". */
  confirmLabel: string;
  cancelLabel?: string;
  /**
   * `destructive` for anything that removes access, reverses a commitment or
   * takes something away; `primary` for a significant but constructive act.
   */
  tone?: 'destructive' | 'primary';
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * The dialog that stands between a tap and something the user cannot easily undo.
 *
 * ==================== WHY THIS EXISTS ====================
 * Before it, nine actions fired on a single tap: cancelling a sale, cancelling a
 * purchase order, removing somebody from a company, and deactivating a customer,
 * supplier, product, variant, category or brand. Every one of them is a
 * full-width button at the bottom of a scrolling screen on a phone, which is
 * exactly where a thumb lands while scrolling.
 *
 * None of those are catastrophic — the domain deliberately deactivates rather
 * than deletes, and a cancelled order can be raised again. But "recoverable"
 * is not the same as "free": cancelling a sale is a commercial fact the
 * business told a customer, and removing a member takes away their access
 * immediately.
 *
 * ==================== WHAT IT IS NOT ====================
 * Not an imperative `confirm()` helper, and not a global dialog manager. It is
 * a controlled component the screen owns, so the screen keeps deciding what it
 * is confirming and what to do about the answer — which is what makes the
 * loading state honest. A promise-based API would have to invent its own
 * pending state and would drift from the mutation's.
 *
 * Not used for ordinary saves. A dialog on every action trains people to
 * dismiss dialogs, which is worse than having none.
 * =========================================================
 *
 * ACCESSIBILITY: the icon is decorative and hidden from screen readers — the
 * tone is already carried by the title, the description and the button's own
 * label, so nothing here depends on colour or iconography alone.
 */
export function ConfirmDialog({
  visible,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Keep it',
  tone = 'destructive',
  loading = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const colors = useThemeColors();

  const icon: IoniconName = tone === 'destructive' ? 'alert-circle-outline' : 'help-circle-outline';
  const ink = tone === 'destructive' ? colors.destructive : colors.primary;

  return (
    <Modal
      visible={visible}
      onClose={onCancel}
      /*
       * The backdrop does NOT dismiss. A confirmation exists because the
       * decision matters, and a stray tap outside the panel is the same
       * accident the dialog is here to prevent. The cancel button and the
       * Android back button (Escape on web) both still cancel, so nobody is
       * trapped. There is no header close button: Modal draws one only with a
       * `title`, and this dialog sets its title in the body instead.
       */
      dismissOnBackdropPress={false}
      footer={
        <View className="flex-row justify-end gap-2">
          <Button label={cancelLabel} variant="ghost" onPress={onCancel} disabled={loading} />
          <Button
            label={confirmLabel}
            variant={tone === 'destructive' ? 'destructive' : 'primary'}
            loading={loading}
            onPress={onConfirm}
          />
        </View>
      }
    >
      <View className="flex-row gap-3">
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          className="mt-0.5"
        >
          <Ionicons name={icon} size={ICON_SIZE} color={ink} />
        </View>

        <View className="flex-1 gap-2">
          <Text variant="heading" accessibilityRole="header">
            {title}
          </Text>
          <Text variant="body" tone="muted">
            {description}
          </Text>
        </View>
      </View>
    </Modal>
  );
}
