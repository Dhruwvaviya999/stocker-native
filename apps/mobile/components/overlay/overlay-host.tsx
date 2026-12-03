import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { BackHandler, Platform, View } from 'react-native';

interface OverlayApi {
  /** Counts a modal overlay in (+1) or out (-1) of the ones on screen. */
  count: (change: 1 | -1) => void;
  /** Draws (or redraws) a dialog over the app, under the id its owner holds. */
  show: (id: string, node: ReactNode) => void;
  hide: (id: string) => void;
}

const OverlayContext = createContext<OverlayApi | null>(null);

interface DialogEntry {
  id: string;
  node: ReactNode;
}

export interface OverlayHostProps {
  children: ReactNode;
}

/**
 * Where bottom sheets and dialogs are drawn: over every screen and the tab bar,
 * in the app's own window. Wrap the navigator in it once, at the root.
 *
 * NOT a native `Modal`: Android reports the keyboard only for the app's own
 * window, so a sheet or dialog in a modal window of its own never learned the
 * keyboard was up, and the field being typed in sat under it. In the app's
 * window they shrink with it (`KeyboardRoom`).
 *
 * While one is open the screens below leave the accessibility tree, which is
 * what a native modal did for free. Dialogs draw above sheets.
 */
export function OverlayHost({ children }: OverlayHostProps) {
  const [open, setOpen] = useState(0);
  const [dialogs, setDialogs] = useState<readonly DialogEntry[]>([]);

  const api = useMemo<OverlayApi>(
    () => ({
      count: (change) => {
        setOpen((current) => Math.max(0, current + change));
      },
      show: (id, node) => {
        setDialogs((current) => {
          const index = current.findIndex((entry) => entry.id === id);
          if (index === -1) return [...current, { id, node }];
          const next = current.slice();
          next[index] = { id, node };
          return next;
        });
      },
      hide: (id) => {
        setDialogs((current) => current.filter((entry) => entry.id !== id));
      },
    }),
    [],
  );

  const covered = open > 0;

  return (
    <OverlayContext.Provider value={api}>
      <BottomSheetModalProvider>
        <View
          style={{ flex: 1 }}
          accessibilityElementsHidden={covered}
          importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
        >
          {children}
        </View>
      </BottomSheetModalProvider>
      {dialogs.map((entry) => (
        <Fragment key={entry.id}>{entry.node}</Fragment>
      ))}
    </OverlayContext.Provider>
  );
}

/** The host, or null outside one (a component rendered on its own). */
export function useOverlayHost(): OverlayApi | null {
  return useContext(OverlayContext);
}

interface KeyEvent {
  key: string;
}
interface KeyTarget {
  addEventListener: (type: 'keydown', listener: (event: KeyEvent) => void) => void;
  removeEventListener: (type: 'keydown', listener: (event: KeyEvent) => void) => void;
}

/**
 * What makes an overlay modal while `open`: the screens below leave the
 * accessibility tree, and the Android back button (Escape on web) calls
 * `onDismiss` instead of leaving the screen behind.
 */
export function useModalLayer(open: boolean, onDismiss: () => void): void {
  const host = useContext(OverlayContext);
  const dismiss = useRef(onDismiss);
  useLayoutEffect(() => {
    dismiss.current = onDismiss;
  });

  useEffect(() => {
    if (!open) return;
    host?.count(1);
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      dismiss.current();
      return true;
    });

    const keys =
      Platform.OS === 'web' ? (globalThis as { document?: KeyTarget }).document : undefined;
    const onKey = (event: KeyEvent): void => {
      if (event.key === 'Escape') dismiss.current();
    };
    keys?.addEventListener('keydown', onKey);

    return () => {
      host?.count(-1);
      back.remove();
      keys?.removeEventListener('keydown', onKey);
    };
  }, [open, host]);
}
