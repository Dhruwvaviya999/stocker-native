/**
 * Stand-in for `@gorhom/bottom-sheet` in Jest, built on the library's own mock.
 *
 * Two changes to it:
 *
 * - Closing reports back. The library's `close()` and `dismiss()` are no-ops,
 *   so a sheet would never report that it had gone and would stay on screen.
 *   Here they report at once, as the real sheet does when its closing
 *   animation ends.
 * - A modal sheet is drawn in the provider, beside the app rather than inside
 *   it, as the real one is through its portal. Inline, it would sit inside the
 *   screens `OverlayHost` hides from screen readers while a sheet is open, and
 *   nothing in it could be found. It also means sheet content renders with the
 *   context of the host, not the screen, exactly as it does in the app.
 */
import {
  Component,
  createContext,
  createElement,
  Fragment,
  useMemo,
  useState,
  type ContextType,
  type ReactNode,
} from 'react';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const mock = require('@gorhom/bottom-sheet/mock') as Record<string, unknown> & {
  default: typeof Component;
  BottomSheetModal: typeof Component;
};

interface SheetHost {
  set: (key: string, node: ReactNode) => void;
  remove: (key: string) => void;
}

const SheetHostContext = createContext<SheetHost | null>(null);

export function BottomSheetModalProvider({ children }: { children?: ReactNode }) {
  const [sheets, setSheets] = useState<Record<string, ReactNode>>({});
  const host = useMemo<SheetHost>(
    () => ({
      set: (key, node) => {
        setSheets((current) => ({ ...current, [key]: node }));
      },
      remove: (key) => {
        setSheets((current) => {
          const next = { ...current };
          delete next[key];
          return next;
        });
      },
    }),
    [],
  );

  return createElement(
    SheetHostContext.Provider,
    { value: host },
    children,
    ...Object.entries(sheets).map(([key, node]) => createElement(Fragment, { key }, node)),
  );
}

interface SheetProps {
  children?: ReactNode;
  onClose?: () => void;
  onDismiss?: () => void;
}

const LibraryBottomSheet = mock.default as unknown as new (
  props: SheetProps,
) => Component<SheetProps>;
const LibraryBottomSheetModal = mock.BottomSheetModal as unknown as new (
  props: SheetProps,
) => Component<SheetProps> & { dismiss(): void };

class BottomSheet extends LibraryBottomSheet {
  close(): void {
    this.props.onClose?.();
  }

  forceClose(): void {
    this.props.onClose?.();
  }
}

let sheetCount = 0;

export class BottomSheetModal extends LibraryBottomSheetModal {
  static contextType = SheetHostContext;

  sheetKey = `sheet-${String((sheetCount += 1))}`;

  get host(): SheetHost | null {
    return this.context as ContextType<typeof SheetHostContext>;
  }

  override componentDidMount(): void {
    this.publish();
  }

  override componentDidUpdate(): void {
    this.publish();
  }

  override componentWillUnmount(): void {
    this.host?.remove(this.sheetKey);
  }

  publish(): void {
    this.host?.set(this.sheetKey, super.render());
  }

  override render(): ReactNode {
    return this.host === null ? super.render() : null;
  }

  override dismiss(): void {
    super.dismiss();
    this.props.onDismiss?.();
  }

  close(): void {
    this.dismiss();
  }

  forceClose(): void {
    this.dismiss();
  }
}

/*
 * CommonJS, so the library mock's whole export list carries over. `module` is
 * declared here rather than taken from Node's types: those arrive through the
 * generated, gitignored `expo-env.d.ts`, which a fresh checkout (CI) lacks.
 */
declare const module: { exports: unknown };

module.exports = {
  ...mock,
  __esModule: true,
  default: BottomSheet,
  BottomSheetModal,
  BottomSheetModalProvider,
};
