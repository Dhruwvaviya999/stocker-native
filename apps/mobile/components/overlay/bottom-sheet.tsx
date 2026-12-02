import BottomSheetCore, {
  BottomSheetBackdrop,
  BottomSheetScrollView,
  BottomSheetTextInput,
  useBottomSheetInternal,
  type BottomSheetBackdropProps,
} from '@gorhom/bottom-sheet';
import { cssInterop } from 'nativewind';
import type { ComponentPropsWithRef, ReactNode, Ref } from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Modal as RNModal,
  TextInput as RNTextInput,
  useWindowDimensions,
  View,
  type TextInputProps,
} from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { SurfaceProvider, Text } from '@/components/ui';
import { radius, spacing } from '@/constants/theme';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

// The sheet's own text input is a gesture-handler wrapper, which NativeWind does
// not know about. Registering it keeps `className` working on it.
cssInterop(BottomSheetTextInput, { className: 'style' });

/** The sheet stops this far below the top inset, so the scrim always shows. */
const TOP_CLEARANCE = 64;
/** M3 drag handle: 32 x 4, centred in a 48px-tall grab area. */
const HANDLE_WIDTH = 32;
const HANDLE_HEIGHT = 4;
const HANDLE_PADDING = 22;
/** M3 scrim. */
const SCRIM_OPACITY = 0.4;

export interface BottomSheetProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
}

function Handle() {
  return (
    <View
      className="items-center"
      style={{ paddingVertical: HANDLE_PADDING }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View
        className="rounded-full bg-border-strong"
        style={{ width: HANDLE_WIDTH, height: HANDLE_HEIGHT }}
      />
    </View>
  );
}

/** The scrim: fades with the sheet's position and closes it when tapped. */
function Backdrop(props: BottomSheetBackdropProps) {
  const colors = useThemeColors();

  return (
    <BottomSheetBackdrop
      {...props}
      appearsOnIndex={0}
      disappearsOnIndex={-1}
      opacity={SCRIM_OPACITY}
      pressBehavior="close"
      accessibilityLabel="Close"
      accessibilityHint="Closes the sheet"
      style={[props.style, { backgroundColor: colors.scrim }]}
    />
  );
}

/**
 * Material 3 modal bottom sheet.
 *
 * It follows the finger: drag the handle or the content to move it, flick or
 * drag it down to dismiss, and the scrim fades with it. It sizes itself to its
 * content up to just below the status bar, then scrolls inside. A tap on the
 * scrim, the Android back button and the parent setting `visible` to false all
 * close it with the same animation.
 *
 * Hosted in a native `Modal` so it is modal to screen readers, sits above every
 * screen and toast, owns the back button, and resizes with the keyboard on
 * Android. Gestures inside a native modal need their own root on Android, hence
 * the `GestureHandlerRootView`.
 */
export function BottomSheet({ visible, onClose, title, children }: BottomSheetProps) {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const sheet = useRef<BottomSheetCore>(null);

  // The modal stays mounted while the sheet animates out, whoever closed it.
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);

  const visibleRef = useRef(visible);
  const wasVisible = useRef(visible);
  useLayoutEffect(() => {
    visibleRef.current = visible;
  }, [visible]);

  useEffect(() => {
    if (!mounted) return;
    if (visible && !wasVisible.current) {
      // Reopened while still animating out.
      sheet.current?.expand();
    } else if (!visible) {
      sheet.current?.close();
    }
    wasVisible.current = visible;
  }, [visible, mounted]);

  const handleClosed = (): void => {
    setMounted(false);
    // Dragged, tapped or backed out: the parent still believes it is open.
    if (visibleRef.current) onClose();
  };

  return (
    <RNModal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      // The Android back button animates the sheet out; the close is reported
      // once it has gone.
      onRequestClose={() => sheet.current?.close()}
    >
      <GestureHandlerRootView style={{ flex: 1 }}>
        <BottomSheetCore
          ref={sheet}
          index={0}
          enableDynamicSizing
          maxDynamicContentSize={windowHeight - insets.top - TOP_CLEARANCE}
          enablePanDownToClose
          animateOnMount
          onClose={handleClosed}
          backdropComponent={Backdrop}
          handleComponent={Handle}
          backgroundStyle={{
            backgroundColor: colors.surface,
            borderTopLeftRadius: radius.xl,
            borderTopRightRadius: radius.xl,
          }}
          // The sheet rises with the keyboard on iOS; on Android the modal's
          // window resizes instead, so the sheet must not also move.
          keyboardBehavior="interactive"
          keyboardBlurBehavior="restore"
          android_keyboardInputMode="adjustResize"
        >
          <BottomSheetScrollView
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            // Keeps the last line of content clear of the home indicator.
            contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xl }}
          >
            <SurfaceProvider value="surface">
              <View accessibilityViewIsModal>
                {title ? (
                  <Text variant="heading" className="px-gutter-lg">
                    {title}
                  </Text>
                ) : null}
                <View className={cn('px-gutter-lg', title && 'pt-3')}>{children}</View>
              </View>
            </SurfaceProvider>
          </BottomSheetScrollView>
        </BottomSheetCore>
      </GestureHandlerRootView>
    </RNModal>
  );
}

export type SheetTextInputProps = TextInputProps & { ref?: Ref<RNTextInput> };
type SheetInputRef = ComponentPropsWithRef<typeof BottomSheetTextInput>['ref'];

/**
 * React Native's text input, except inside a sheet, where it is the sheet's
 * own: that one tells the sheet the keyboard belongs to it, so the sheet rises
 * above the keyboard instead of being covered by it.
 */
export function SheetTextInput({ ref, ...props }: SheetTextInputProps) {
  const sheet = useBottomSheetInternal(true);
  if (sheet === null) return <RNTextInput ref={ref} {...props} />;
  // The sheet's input types its ref through the gesture handler's wrapper; it
  // resolves to the same native text input.
  return <BottomSheetTextInput ref={ref as SheetInputRef} {...props} />;
}
