import {
  BottomSheetBackdrop,
  BottomSheetModal,
  BottomSheetScrollView,
  BottomSheetTextInput,
  useBottomSheetInternal,
  type BottomSheetBackdropProps,
} from '@gorhom/bottom-sheet';
import { cssInterop } from 'nativewind';
import type { ComponentPropsWithRef, ComponentRef, ReactNode, Ref } from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Platform,
  TextInput as RNTextInput,
  useWindowDimensions,
  View,
  type TextInputProps,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { SurfaceProvider, Text } from '@/components/ui';
import { radius, spacing } from '@/constants/theme';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import { useKeyboardHeight } from './keyboard';
import { useModalLayer } from './overlay-host';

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
 * With the keyboard up it sits on top of the keyboard and shrinks to fit the
 * space left, scrolling the field being typed in into view. Drawn by
 * `OverlayHost`, so it covers every screen and the tab bar.
 */
export function BottomSheet({ visible, onClose, title, children }: BottomSheetProps) {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  // Android: `KeyboardRoom` shrinks the sheet's container to the space above
  // the keyboard, so the sheet's tallest size shrinks with it. iOS: the sheet
  // rises with the keyboard by itself (`keyboardBehavior`).
  const keyboardHeight = useKeyboardHeight();
  const keyboard = Platform.OS === 'android' ? keyboardHeight : 0;
  const sheet = useRef<BottomSheetModal>(null);

  // The sheet stays mounted while it animates out, whoever closed it.
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);

  const visibleRef = useRef(visible);
  useLayoutEffect(() => {
    visibleRef.current = visible;
  }, [visible]);

  useEffect(() => {
    if (!mounted) return;
    if (visible) sheet.current?.present();
    else sheet.current?.dismiss();
  }, [visible, mounted]);

  useModalLayer(visible, () => sheet.current?.dismiss());

  const handleDismissed = (): void => {
    setMounted(false);
    // Dragged, tapped or backed out: the parent still believes it is open.
    if (visibleRef.current) onClose();
  };

  if (!mounted) return null;

  return (
    <BottomSheetModal
      ref={sheet}
      index={0}
      enableDynamicSizing
      maxDynamicContentSize={windowHeight - insets.top - TOP_CLEARANCE - keyboard}
      enablePanDownToClose
      onDismiss={handleDismissed}
      backdropComponent={Backdrop}
      handleComponent={Handle}
      backgroundStyle={{
        backgroundColor: colors.surface,
        borderTopLeftRadius: radius.xl,
        borderTopRightRadius: radius.xl,
      }}
      // iOS: the sheet rises with the keyboard by itself. Android: `adjustResize`
      // tells it the container resizes instead (`KeyboardRoom`), so it
      // re-measures and sits on top of the keyboard rather than moving twice.
      keyboardBehavior="interactive"
      keyboardBlurBehavior="restore"
      android_keyboardInputMode="adjustResize"
    >
      <BottomSheetScrollView
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        // Keeps the last line of content clear of the home indicator (and, with
        // the keyboard up on Android, of the keyboard's lower edge).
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
    </BottomSheetModal>
  );
}

export type SheetTextInputProps = TextInputProps & {
  ref?: Ref<ComponentRef<typeof RNTextInput>>;
};
type SheetInputRef = ComponentPropsWithRef<typeof BottomSheetTextInput>['ref'];

/**
 * React Native's text input, except inside a sheet, where it is the sheet's
 * own: that one tells the sheet the keyboard belongs to it, so the sheet rises
 * above the keyboard instead of being covered by it.
 *
 * A controlled `value` is MIRRORED here (`useMirroredText`), so fast typing
 * never loses a character in a sheet or a dialog.
 */
export function SheetTextInput({ ref, value, onChangeText, ...props }: SheetTextInputProps) {
  const sheet = useBottomSheetInternal(true);
  const mirror = useMirroredText(value, onChangeText);

  if (sheet === null) {
    return (
      <RNTextInput ref={ref} {...props} value={mirror.value} onChangeText={mirror.onChangeText} />
    );
  }
  // The sheet's input types its ref through the gesture handler's wrapper; it
  // resolves to the same native text input.
  return (
    <BottomSheetTextInput
      ref={ref as SheetInputRef}
      {...props}
      value={mirror.value}
      onChangeText={mirror.onChangeText}
    />
  );
}

interface MirroredText {
  value: string | undefined;
  onChangeText: (text: string) => void;
}

/**
 * The text a controlled field shows: what was just typed, until its owner
 * hands back something else.
 *
 * Sheets and dialogs are drawn in `OverlayHost`, and a portal passes the
 * owner's render along one effect later. For that one render the field held
 * the owner's PREVIOUS value, React Native wrote it back into the native
 * field, and a key pressed in that moment was lost: fast typing dropped
 * characters. The mirror changes in the same render as the keystroke, so the
 * native field is never sent an older text.
 *
 * A new `value` from the owner wins, unless it is a text this field typed and
 * the owner is only catching up with it (even an older one, if the owner is
 * more than a keystroke behind). Clearing, resetting or setting the text in
 * code therefore still works. An owner that refuses an edit by keeping its old
 * value is not supported: the field would keep the edit.
 */
function useMirroredText(
  value: string | undefined,
  onChangeText: ((text: string) => void) | undefined,
): MirroredText {
  const [text, setText] = useState(value);
  // Texts typed here that the owner has not handed back yet, oldest first.
  const [pending, setPending] = useState<readonly string[]>([]);
  const [seen, setSeen] = useState(value);

  if (value !== seen) {
    setSeen(value);
    const echo = value === undefined ? -1 : pending.indexOf(value);
    if (echo === -1) {
      // From outside: cleared, reset or set in code. It wins.
      setText(value);
      setPending([]);
    } else {
      // The owner catching up with what was typed.
      setPending(pending.slice(echo + 1));
    }
  }

  return {
    // Uncontrolled stays uncontrolled.
    value: value === undefined ? undefined : text,
    onChangeText: (next) => {
      if (value !== undefined) {
        setText(next);
        setPending((current) => [...current, next]);
      }
      onChangeText?.(next);
    },
  };
}
