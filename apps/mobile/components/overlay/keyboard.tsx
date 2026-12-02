import { useEffect, useState, type ReactNode } from 'react';
import { Keyboard, Platform, View } from 'react-native';

/**
 * The on-screen keyboard's height as React Native reports it, 0 while it is
 * down, and always 0 on web.
 *
 * On Android that is the keyboard ABOVE the navigation bar; on iOS it already
 * includes the home indicator. Read once it has arrived on Android
 * (`keyboardDidShow`), as it starts to move on iOS (`keyboardWillShow`).
 */
export function useKeyboardHeight(): number {
  const [height, setHeight] = useState(() =>
    Platform.OS !== 'web' && Keyboard.isVisible() ? (Keyboard.metrics()?.height ?? 0) : 0,
  );

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const ios = Platform.OS === 'ios';
    const shown = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', (event) => {
      setHeight(event.endCoordinates.height);
    });
    const hidden = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => {
      setHeight(0);
    });
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);

  return height;
}

export interface KeyboardRoomProps {
  children: ReactNode;
}

/**
 * Android: shrinks the app to the space above the keyboard while it is up.
 *
 * Before edge to edge, Android did this itself (`adjustResize`), and the app
 * was built on it: a screen's scroll view shrinks and brings the focused field
 * into view, a bottom sheet re-measures its container and sits on top of the
 * keyboard, a dialog centres in what is left. Edge to edge, the window no
 * longer shrinks, so every one of those ended up under the keyboard. This puts
 * the resize back, once, at the root.
 *
 * It shrinks by the height React Native reports, which stops at the top of the
 * navigation bar, so the bottom safe-area padding every screen and sheet
 * already has is what sits behind the keyboard's lower edge.
 *
 * iOS never resized the window: there screens avoid the keyboard themselves
 * (`Screen`), and so do sheets and dialogs.
 */
export function KeyboardRoom({ children }: KeyboardRoomProps) {
  const height = useKeyboardHeight();
  return (
    <View style={{ flex: 1, marginBottom: Platform.OS === 'android' ? height : 0 }}>
      {children}
    </View>
  );
}
