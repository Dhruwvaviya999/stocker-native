/**
 * The toast's promise: an outcome is confirmed, the confirmation goes away on
 * its own or on a tap, and a screen rendered without a provider still works.
 */

import { act, fireEvent, screen } from '@testing-library/react-native';

import { Button } from '@/components/ui';
import { renderWithProviders } from '@/test-utils';

import { TOAST_DURATION_MS, ToastProvider, useToast } from './toast';

function Trigger({ message = 'Product created' }: { message?: string }) {
  const toast = useToast();
  return (
    <Button
      label="Save"
      onPress={() => {
        toast.success(message, 'AB-101 is in the catalog');
      }}
    />
  );
}

describe('Toast', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('shows the message and its description', async () => {
    await renderWithProviders(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Product created')).toBeTruthy();
    expect(screen.getByText('AB-101 is in the catalog')).toBeTruthy();
  });

  it('dismisses on tap', async () => {
    await renderWithProviders(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    await fireEvent.press(
      await screen.findByLabelText('Product created. AB-101 is in the catalog'),
    );

    expect(screen.queryByText('Product created')).toBeNull();
  });

  it('dismisses itself after a few seconds', async () => {
    jest.useFakeTimers();
    await renderWithProviders(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Product created')).toBeTruthy();

    await act(async () => {
      jest.advanceTimersByTime(TOAST_DURATION_MS);
    });

    expect(screen.queryByText('Product created')).toBeNull();
  });

  it('does nothing, rather than crash, with no provider above it', async () => {
    await renderWithProviders(<Trigger />);

    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));

    expect(screen.queryByText('Product created')).toBeNull();
  });
});
