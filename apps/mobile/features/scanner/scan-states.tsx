import Ionicons from '@expo/vector-icons/Ionicons';
import { View } from 'react-native';

import { Button, Card, Text, type IoniconName } from '@/components/ui';
import { useThemeColors } from '@/lib/theme';

/**
 * Everything the scanner says when it cannot get on with the job.
 *
 * ONE SHAPE FOR ALL OF THEM. Six near-identical panels written six times is six
 * places for the "Enter manually" button to be forgotten — and that button is
 * the one thing every failure here has in common, because typing the digits
 * works when the camera, the lighting, the label and the permission do not.
 *
 * EVERY STATE OFFERS A NEXT ACTION. "Barcode not found" with no button is a
 * dead end that leaves somebody tapping the back arrow; the difference between
 * a scanner people use and one they abandon is mostly what happens on the
 * unhappy path.
 *
 * The panels sit on a solid surface rather than over the preview. A message
 * that matters is not asked to compete with a moving camera image for contrast.
 */

export interface ScanNoticeProps {
  icon: IoniconName;
  tone: 'neutral' | 'warning' | 'destructive';
  title: string;
  description: string;
  /** The code involved, rendered monospaced-ish so digits can be read back. */
  barcode?: string;
  primary?: { label: string; onPress: () => void };
  secondary?: { label: string; onPress: () => void };
  tertiary?: { label: string; onPress: () => void };
}

const TONE_CHIP: Readonly<Record<ScanNoticeProps['tone'], string>> = {
  neutral: 'bg-surface-secondary',
  warning: 'bg-warning-subtle',
  destructive: 'bg-destructive-subtle',
};

export function ScanNotice({
  icon,
  tone,
  title,
  description,
  barcode,
  primary,
  secondary,
  tertiary,
}: ScanNoticeProps) {
  const colors = useThemeColors();
  const iconColor =
    tone === 'destructive'
      ? colors.destructive
      : tone === 'warning'
        ? colors.warning
        : colors.subtle;

  return (
    <View
      className="gap-4 px-gutter py-6"
      // ANNOUNCED, not merely labelled. `accessibilityRole="alert"` on its own
      // does nothing: React Native only announces a change automatically when
      // `accessibilityLiveRegion` is set on Android, and only treats a View as
      // one element when `accessible` is true. Without all three, the panel
      // that reports "barcode not found" was silent — and the scanner
      // deliberately suppresses its status strip for exactly these states, so
      // nothing else was saying it either.
      accessible
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      accessibilityLabel={`${title}. ${description}${
        barcode === undefined || barcode === '' ? '' : ` Barcode ${barcode}.`
      }`}
    >
      <View className="items-center gap-3">
        <View className={`h-14 w-14 items-center justify-center rounded-full ${TONE_CHIP[tone]}`}>
          <Ionicons name={icon} size={26} color={iconColor} />
        </View>
        <Text variant="heading" className="text-center">
          {title}
        </Text>
        <Text variant="body" tone="muted" className="max-w-[300px] text-center">
          {description}
        </Text>
        {barcode === undefined || barcode === '' ? null : (
          <Card padding="sm" variant="flat">
            {/*
              Shown back, always. Somebody who has just been told their scan
              failed needs to see WHAT was read — half the time the answer is
              that the camera caught the wrong label, and that is only visible
              if the digits are on screen.
            */}
            <Text variant="bodySm" weight="medium" className="text-center">
              {barcode}
            </Text>
          </Card>
        )}
      </View>

      <View className="gap-2">
        {primary === undefined ? null : (
          <Button label={primary.label} fullWidth onPress={primary.onPress} />
        )}
        {secondary === undefined ? null : (
          <Button
            label={secondary.label}
            variant="outline"
            fullWidth
            onPress={secondary.onPress}
          />
        )}
        {tertiary === undefined ? null : (
          <Button label={tertiary.label} variant="ghost" fullWidth onPress={tertiary.onPress} />
        )}
      </View>
    </View>
  );
}

/* -------------------------------------------------------------------------- */
/* Permission                                                                 */
/* -------------------------------------------------------------------------- */

export interface CameraPermissionNoticeProps {
  /** False once the OS has stopped showing its dialog. */
  canAskAgain: boolean;
  requesting: boolean;
  onRequest: () => void;
  onOpenSettings: () => void;
  onEnterManually: () => void;
}

/**
 * The camera explanation and request.
 *
 * WHY THE APP ASKS IS STATED BEFORE THE DIALOG APPEARS, not after. A system
 * prompt out of nowhere is the single most common reason a camera permission is
 * refused, and a refusal is expensive here: on Android the OS stops offering
 * the dialog, and the only remedy left is a trip through Settings.
 *
 * The request is on a BUTTON. Nothing prompts at mount — see
 * `useCameraPermission` — so opening this screen twice does not ask twice.
 */
export function CameraPermissionNotice({
  canAskAgain,
  requesting,
  onRequest,
  onOpenSettings,
  onEnterManually,
}: CameraPermissionNoticeProps) {
  if (canAskAgain) {
    return (
      <ScanNotice
        icon="camera-outline"
        tone="neutral"
        title="Use the camera to scan"
        description="Stocker reads the barcode on the label to find the product. Nothing is recorded or uploaded — the camera is only used while this screen is open."
        primary={{
          label: requesting ? 'Waiting for permission' : 'Allow camera access',
          onPress: onRequest,
        }}
        secondary={{ label: 'Enter barcode instead', onPress: onEnterManually }}
      />
    );
  }

  return (
    <ScanNotice
      icon="lock-closed-outline"
      tone="warning"
      title="Camera access is off"
      description="Turn the camera on for Stocker in your device settings to scan barcodes. You can still find products by typing the barcode."
      // Settings is offered FIRST because it is the only thing that fixes the
      // camera. Manual entry is offered too, because it works right now.
      primary={{ label: 'Open Settings', onPress: onOpenSettings }}
      secondary={{ label: 'Enter barcode instead', onPress: onEnterManually }}
    />
  );
}
