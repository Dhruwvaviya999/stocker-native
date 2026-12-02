import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * How much of the window the on-screen keyboard covers, measured up from the
 * bottom edge; 0 while it is down, and always on web.
 *
 * The app runs edge to edge, so Android no longer shrinks the window for the
 * keyboard: an overlay has to make room for it itself. React Native reports
 * the Android keyboard's height above the navigation bar, which the window
 * also runs under, so the bar's inset is added back; the iOS height already
 * includes the home indicator.
 *
 * Android only reports the keyboard for the app's own window, which is why
 * sheets and dialogs are drawn there (`OverlayHost`) and not in a native modal.
 */
export function useKeyboardOverlap(): number {
  const insets = useSafeAreaInsets();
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

  if (height === 0) return 0;
  return Platform.OS === 'android' ? height + insets.bottom : height;
}
