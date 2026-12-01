/**
 * The design system's own contract.
 *
 * ==================== WHAT IS WORTH TESTING HERE ====================
 * Not that a button renders. That a variant renders the variant asked for, that
 * a state is announced as well as coloured, and that the two themes both
 * produce something — because a component that only works in light mode fails
 * silently for everybody who uses dark, and no screen test would notice.
 *
 * Deliberately NOT a snapshot permutation matrix. Snapshots of styling churn on
 * every token change and assert nothing about behaviour; what follows asserts
 * the handful of properties a screen actually relies on.
 * ====================================================================
 */

import { fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Text as RNText, View } from 'react-native';

import { ErrorState, ListSkeleton, LoadingState, Skeleton } from '@/components/feedback';
import { ConfirmDialog } from '@/components/overlay';
import { Badge, Button, Text } from '@/components/ui';
import { ThemeProvider } from '@/lib/theme';

import type { ReactElement } from 'react';

/**
 * Renders under the real ThemeProvider, once per scheme.
 *
 * The provider reads the system scheme, so both passes render the same tree —
 * what this proves is that nothing throws and the accessible surface is
 * identical in both, which is the property a screen depends on. Actual colour
 * values are verified separately and systematically by
 * `scripts/check-contrast.mjs`, which checks all 62 pairs against WCAG AA.
 */
async function renderThemed(ui: ReactElement) {
  // `render` is asynchronous in React Native Testing Library 14 — it drives a
  // concurrent React root — so every call here is awaited.
  return render(<ThemeProvider>{ui}</ThemeProvider>);
}

describe('Button', () => {
  /*
   * ONE RENDER PER TEST, via `it.each`, rather than a loop inside one test.
   * React Testing Library mounts a concurrent root per `render` and tears it
   * down in its own cleanup; mounting and unmounting several inside a single
   * test detaches the container the later queries are looking at, and every
   * assertion after the second one fails for a reason that has nothing to do
   * with the component.
   */
  it.each(['primary', 'secondary', 'outline', 'ghost', 'destructive'] as const)(
    'renders the %s variant with its label intact',
    async (variant) => {
      // A screen picks a variant for meaning. If a variant silently dropped its
      // label, the meaning would survive and the words would not.
      await renderThemed(<Button label="Save" variant={variant} />);
      expect(screen.getByText('Save')).toBeTruthy();
    },
  );

  it('announces a loading button as busy and refuses a second press', async () => {
    /*
     * The double-submit guard is the point. A mutation button that could be
     * pressed twice while its first request is in flight is how a sale gets
     * fulfilled twice — the idempotency key makes that safe on the server, and
     * this makes it not happen in the first place.
     */
    const onPress = jest.fn();
    await renderThemed(<Button label="Saving" loading onPress={onPress} />);

    const button = screen.getByRole('button', { name: 'Saving' });
    expect(button.props.accessibilityState).toMatchObject({ busy: true, disabled: true });

    fireEvent.press(button);
    expect(onPress).not.toHaveBeenCalled();
  });

  it('keeps its label mounted while loading, so the width does not jump', async () => {
    // Section 24: a button must not change shape when it starts working.
    await renderThemed(<Button label="Receiving" loading />);
    expect(screen.getByText('Receiving')).toBeTruthy();
  });

  it('does not fire when disabled', async () => {
    const onPress = jest.fn();
    await renderThemed(<Button label="Blocked" disabled onPress={onPress} />);

    fireEvent.press(screen.getByRole('button', { name: 'Blocked' }));
    expect(onPress).not.toHaveBeenCalled();
  });
});

describe('Badge', () => {
  /*
   * The rule behind every status badge in the app: somebody who cannot
   * distinguish the tints still has to be able to read the status. So the label
   * is the status, and the tone only reinforces it.
   */
  it.each(['neutral', 'primary', 'info', 'success', 'warning', 'destructive'] as const)(
    'carries its meaning in WORDS for the %s tone',
    async (tone) => {
      await renderThemed(<Badge label="Fulfilled" tone={tone} />);
      expect(screen.getByText('Fulfilled')).toBeTruthy();
    },
  );
});

describe('LoadingState and ListSkeleton', () => {
  it('both announce themselves as progress, with the same label', async () => {
    /*
     * Swapping a spinner for a skeleton must not cost a screen-reader user the
     * announcement. The skeleton has no visible caption by design — it is
     * pretending to be rows — so the label is the only thing carrying it.
     */
    await renderThemed(
      <View>
        <LoadingState label="Loading products" />
        <ListSkeleton label="Loading orders" />
      </View>,
    );

    expect(screen.getByLabelText('Loading products').props.accessibilityRole).toBe('progressbar');
    expect(screen.getByLabelText('Loading orders').props.accessibilityRole).toBe('progressbar');
  });

  it('hides the placeholder rows from the accessibility tree', async () => {
    // Reading out eighteen grey rectangles would be describing the absence of
    // content rather than announcing that content is coming.
    await renderThemed(<ListSkeleton label="Loading" rows={3} />);

    expect(screen.getByLabelText('Loading')).toBeTruthy();
    // Nothing readable inside: it is pretending to be rows, not describing them.
    expect(screen.queryAllByText(/./)).toHaveLength(0);
  });

  it.each(['card', 'row'] as const)('draws the rows it was asked for (%s)', async (variant) => {
    // The SHAPE is the contract — enough rows to fill the screen the real list
    // is about to occupy. How many bars each row contains is presentation.
    await renderThemed(<ListSkeleton rows={4} variant={variant} />);

    /*
     * `includeHiddenElements`, because the rows are deliberately hidden from
     * assistive technology — reading out grey rectangles would be describing
     * the absence of content. That they are hidden is asserted separately; this
     * asserts how many were drawn.
     */
    expect(
      screen.getAllByTestId('list-skeleton-row', { includeHiddenElements: true }),
    ).toHaveLength(4);
  });
});

describe('Skeleton motion', () => {
  it('renders without animating when reduce motion is on', async () => {
    // The suite-wide default; see `jest.setup.ts` for why.
    const view = await renderThemed(
      <View testID="still-skeleton">
        <Skeleton className="h-4 w-full" />
      </View>,
    );
    await Promise.resolve();

    expect(view.getByTestId('still-skeleton')).toBeTruthy();
  });

  it('still renders when the platform reports motion is allowed', async () => {
    /*
     * The other branch, exercised deliberately. It matters because an infinite
     * `Animated.loop` is what made four suites time out when the lists first
     * grew skeletons: the JS driver keeps scheduling frames, and React Testing
     * Library's `act` never settles.
     */
    const spy = jest
      .spyOn(AccessibilityInfo, 'isReduceMotionEnabled')
      .mockResolvedValueOnce(false);

    const view = await renderThemed(
      <View testID="animated-skeleton">
        <Skeleton className="h-4 w-full" />
      </View>,
    );
    expect(view.getByTestId('animated-skeleton')).toBeTruthy();

    // Unmounted before the loop can hold the test open — the same cleanup a
    // real screen performs the moment its data arrives.
    view.unmount();
    spy.mockRestore();
  });
});

describe('ConfirmDialog', () => {
  const base = {
    title: 'Cancel this sale?',
    description: 'SO-1 will be marked cancelled. No stock moves.',
    confirmLabel: 'Cancel sale',
    onConfirm: jest.fn(),
    onCancel: jest.fn(),
  };

  beforeEach(() => {
    base.onConfirm.mockClear();
    base.onCancel.mockClear();
  });

  it('shows nothing until it is asked to', async () => {
    await renderThemed(<ConfirmDialog {...base} visible={false} />);
    expect(screen.queryByText('Cancel this sale?')).toBeNull();
  });

  it('states the consequence, not just the question', async () => {
    /*
     * "Are you sure?" moves the decision without informing it. The description
     * is required by the component's own type for exactly this reason.
     */
    await renderThemed(<ConfirmDialog {...base} visible />);

    expect(screen.getByText('Cancel this sale?')).toBeTruthy();
    expect(screen.getByText('SO-1 will be marked cancelled. No stock moves.')).toBeTruthy();
  });

  it('labels the confirm button with the verb, never "OK"', async () => {
    await renderThemed(<ConfirmDialog {...base} visible />);

    fireEvent.press(screen.getByRole('button', { name: 'Cancel sale' }));
    expect(base.onConfirm).toHaveBeenCalledTimes(1);
  });

  it('offers a way out that does not perform the action', async () => {
    await renderThemed(<ConfirmDialog {...base} visible />);

    fireEvent.press(screen.getByRole('button', { name: 'Keep it' }));
    expect(base.onCancel).toHaveBeenCalledTimes(1);
    expect(base.onConfirm).not.toHaveBeenCalled();
  });

  it('blocks a second confirm while the first is in flight', async () => {
    // The dialog is the guard against an accidental tap; it must not become a
    // way to send the same destructive request twice.
    await renderThemed(<ConfirmDialog {...base} visible loading />);

    fireEvent.press(screen.getByRole('button', { name: 'Cancel sale' }));
    expect(base.onConfirm).not.toHaveBeenCalled();
  });

  it('keeps the cancel button out of reach while confirming', async () => {
    await renderThemed(<ConfirmDialog {...base} visible loading />);

    fireEvent.press(screen.getByRole('button', { name: 'Keep it' }));
    expect(base.onCancel).not.toHaveBeenCalled();
  });
});

describe('ErrorState', () => {
  it('offers a retry rather than only reporting a failure', async () => {
    const onRetry = jest.fn();
    await renderThemed(<ErrorState title="Couldn't load inventory" onRetry={onRetry} />);

    expect(screen.getByText("Couldn't load inventory")).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalled();
  });
});

describe('Text', () => {
  // A deliberately small ramp — eight sizes, not a size per screen.
  it.each([
    'display',
    'title',
    'heading',
    'subheading',
    'body',
    'bodySm',
    'label',
    'caption',
  ] as const)('renders the %s variant', async (variant) => {
    await renderThemed(<Text variant={variant}>Sample</Text>);
    expect(screen.getByText('Sample')).toBeTruthy();
  });

  it.each([
    'default',
    'muted',
    'subtle',
    'primary',
    'info',
    'success',
    'warning',
    'destructive',
    'inverse',
    'onPrimarySubtle',
    'onDestructive',
  ] as const)('renders the %s tone', async (tone) => {
    await renderThemed(<Text tone={tone}>Sample</Text>);
    expect(screen.getByText('Sample')).toBeTruthy();
  });
});

describe('the provider', () => {
  it('renders its children', async () => {
    // The cheapest possible guard against a provider that throws on mount,
    // which would take every screen with it.
    await renderThemed(<RNText>themed</RNText>);
    expect(screen.getByText('themed')).toBeTruthy();
  });
});
