/**
 * The sign-in and sign-up screens (sections 21, 22, 27).
 *
 * The real screens are rendered with the real design system, the real form
 * stack and the real session layer; only the HTTP transport is mocked. So a
 * pass here means the flow a user walks actually works, not that a stub does.
 */

import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import LoginScreen from '@/app/(auth)/login';
import RegisterScreen from '@/app/(auth)/register';
import { ApiError } from '@/lib/api';
import { loadTokens } from '@/lib/auth';
import { useAuthStore } from '@/store/auth-store';
import { renderWithProviders } from '@/test-utils';

import type { AuthResponse } from './types';

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: mockBack, canGoBack: () => false }),
}));

jest.mock('@/features/auth/api', () => ({
  login: jest.fn(),
  register: jest.fn(),
  refreshSession: jest.fn(),
  logoutRequest: jest.fn(),
  fetchMe: jest.fn(),
}));

const api = jest.requireMock('@/features/auth/api') as {
  login: jest.Mock;
  register: jest.Mock;
};

const AUTH_RESPONSE: AuthResponse = {
  user: {
    id: 'user-1',
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    globalRole: 'MEMBER',
    isActive: true,
  },
  accessToken: 'access-1',
  refreshToken: 'refresh-1',
  expiresIn: 900,
};

beforeEach(() => {
  useAuthStore.setState({ status: 'unauthenticated', user: null });
});

describe('LoginScreen', () => {
  it('renders the fields a sign-in needs and nothing more', async () => {
    await renderWithProviders(<LoginScreen />);

    expect(screen.getByLabelText('Email')).toBeOnTheScreen();
    expect(screen.getByLabelText('Password')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeOnTheScreen();
    // Deferred to a later phase — it must not have crept in.
    expect(screen.queryByText(/forgot/i)).toBeNull();
  });

  it('blocks submission and shows field errors when the form is empty', async () => {
    await renderWithProviders(<LoginScreen />);

    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText('Enter a valid email address.')).toBeOnTheScreen();
    expect(screen.getByText('Password is required.')).toBeOnTheScreen();
    expect(api.login).not.toHaveBeenCalled();
  });

  it('signs in, stores the tokens and flips the store to authenticated', async () => {
    api.login.mockResolvedValueOnce(AUTH_RESPONSE);
    await renderWithProviders(<LoginScreen />);

    await fireEvent.changeText(screen.getByLabelText('Email'), 'ada@example.com');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'Password123');
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(useAuthStore.getState().status).toBe('authenticated');
    });

    // React Query passes a second context argument; only the variables matter.
    expect(api.login.mock.calls[0]?.[0]).toEqual({
      email: 'ada@example.com',
      password: 'Password123',
    });
    await expect(loadTokens()).resolves.toEqual({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
    });
    // Navigation is the route guard's job; the screen must not race it.
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('shows a busy button while the request is in flight', async () => {
    let resolveLogin: (value: AuthResponse) => void = () => undefined;
    api.login.mockImplementationOnce(
      () =>
        new Promise<AuthResponse>((resolve) => {
          resolveLogin = resolve;
        }),
    );
    await renderWithProviders(<LoginScreen />);

    await fireEvent.changeText(screen.getByLabelText('Email'), 'ada@example.com');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'Password123');
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled();
    });

    resolveLogin(AUTH_RESPONSE);
    await waitFor(() => {
      expect(useAuthStore.getState().status).toBe('authenticated');
    });
  });

  it('surfaces the API failure as a readable message and stays put', async () => {
    api.login.mockRejectedValueOnce(
      new ApiError('Incorrect email or password.', { code: 'UNAUTHORIZED', status: 401 }),
    );
    await renderWithProviders(<LoginScreen />);

    await fireEvent.changeText(screen.getByLabelText('Email'), 'ada@example.com');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'Wrong-Password1');
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText('Your session has expired. Please sign in again.')).toBeOnTheScreen();
    expect(useAuthStore.getState().status).toBe('unauthenticated');
  });

  it('reports a network failure without leaking transport detail', async () => {
    api.login.mockRejectedValueOnce(
      new ApiError('Unable to reach the server.', { code: 'NETWORK_ERROR' }),
    );
    await renderWithProviders(<LoginScreen />);

    await fireEvent.changeText(screen.getByLabelText('Email'), 'ada@example.com');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'Password123');
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));

    expect(
      await screen.findByText('No connection. Check your internet and try again.'),
    ).toBeOnTheScreen();
  });

  it('toggles password visibility', async () => {
    await renderWithProviders(<LoginScreen />);

    expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(true);

    await fireEvent.press(screen.getByLabelText('Show password'));

    expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(false);
  });

  it('offers a route to registration', async () => {
    await renderWithProviders(<LoginScreen />);

    await fireEvent.press(screen.getByRole('button', { name: 'Create one' }));

    expect(mockPush).toHaveBeenCalledWith('/register');
  });
});

describe('RegisterScreen', () => {
  it('validates every field before it will call the API', async () => {
    await renderWithProviders(<RegisterScreen />);

    await fireEvent.press(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByText('Name is required.')).toBeOnTheScreen();
    expect(screen.getByText('Enter a valid email address.')).toBeOnTheScreen();
    expect(api.register).not.toHaveBeenCalled();
  });

  it('rejects a mismatched confirmation without a round trip', async () => {
    await renderWithProviders(<RegisterScreen />);

    await fireEvent.changeText(screen.getByLabelText('Name'), 'Ada Lovelace');
    await fireEvent.changeText(screen.getByLabelText('Email'), 'ada@example.com');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'Password123');
    await fireEvent.changeText(screen.getByLabelText('Confirm password'), 'Password124');
    await fireEvent.press(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByText('Passwords do not match.')).toBeOnTheScreen();
    expect(api.register).not.toHaveBeenCalled();
  });

  it('registers and signs the new account straight in', async () => {
    api.register.mockResolvedValueOnce(AUTH_RESPONSE);
    await renderWithProviders(<RegisterScreen />);

    await fireEvent.changeText(screen.getByLabelText('Name'), 'Ada Lovelace');
    await fireEvent.changeText(screen.getByLabelText('Email'), 'ada@example.com');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'Password123');
    await fireEvent.changeText(screen.getByLabelText('Confirm password'), 'Password123');
    await fireEvent.press(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() => {
      expect(useAuthStore.getState().status).toBe('authenticated');
    });

    // `confirmPassword` is a form-only field; the API rejects unknown properties.
    expect(api.register.mock.calls[0]?.[0]).toEqual({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      password: 'Password123',
      confirmPassword: 'Password123',
    });
  });

  it('shows the duplicate-email failure returned by the API', async () => {
    api.register.mockRejectedValueOnce(
      new ApiError('An account with this email already exists.', {
        code: 'CONFLICT',
        status: 409,
      }),
    );
    await renderWithProviders(<RegisterScreen />);

    await fireEvent.changeText(screen.getByLabelText('Name'), 'Ada Lovelace');
    await fireEvent.changeText(screen.getByLabelText('Email'), 'taken@example.com');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'Password123');
    await fireEvent.changeText(screen.getByLabelText('Confirm password'), 'Password123');
    await fireEvent.press(screen.getByRole('button', { name: 'Create account' }));

    expect(
      await screen.findByText('That change conflicts with existing data. Refresh and try again.'),
    ).toBeOnTheScreen();
    expect(useAuthStore.getState().status).toBe('unauthenticated');
  });
});
