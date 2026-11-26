/**
 * The company sign-in and platform sign-in screens (sections 21, 22, 27).
 *
 * The real screens are rendered with the real design system, the real form
 * stack and the real session layer; only the HTTP transport is mocked. So a
 * pass here means the flow a user walks actually works, not that a stub does.
 */

import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import LoginScreen from '@/app/(auth)/login';
import PlatformLoginScreen from '@/app/(auth)/platform-login';
import { ApiError } from '@/lib/api';
import { getActiveCompanyId, loadTokens } from '@/lib/auth';
import { useAuthStore } from '@/store/auth-store';
import { renderWithProviders } from '@/test-utils';

import type { AuthResponse, CompanyLoginResponse } from './types';

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: mockBack, canGoBack: () => false }),
}));

jest.mock('@/features/auth/api', () => ({
  login: jest.fn(),
  platformLogin: jest.fn(),
  refreshSession: jest.fn(),
  logoutRequest: jest.fn(),
  fetchMe: jest.fn(),
}));

const api = jest.requireMock('@/features/auth/api') as {
  login: jest.Mock;
  platformLogin: jest.Mock;
  fetchMe: jest.Mock;
};

const MEMBERSHIP = {
  company: { id: 'company-step', name: 'Step Enterprise', code: 'STEP', isActive: true },
  membershipId: 'm-1',
  role: 'ADMIN' as const,
  username: 'admin01',
  isActive: true,
};

const AUTH_RESPONSE: CompanyLoginResponse = {
  user: {
    id: 'user-1',
    name: 'Ada Lovelace',
    email: null,
    globalRole: 'MEMBER',
    isActive: true,
  },
  accessToken: 'access-1',
  refreshToken: 'refresh-1',
  expiresIn: 900,
  company: MEMBERSHIP,
};

const PLATFORM_RESPONSE: AuthResponse = {
  user: {
    id: 'root-1',
    name: 'Platform Admin',
    email: 'ops@example.com',
    globalRole: 'SUPER_ADMIN',
    isActive: true,
  },
  accessToken: 'access-p',
  refreshToken: 'refresh-p',
  expiresIn: 900,
};

async function fillCompanyLogin(code: string, username: string, password: string): Promise<void> {
  await fireEvent.changeText(screen.getByLabelText('Company code'), code);
  await fireEvent.changeText(screen.getByLabelText('Username'), username);
  await fireEvent.changeText(screen.getByLabelText('Password'), password);
}

beforeEach(() => {
  useAuthStore.setState({ status: 'unauthenticated', user: null });
  api.fetchMe.mockResolvedValue({
    user: AUTH_RESPONSE.user,
    companies: [MEMBERSHIP],
    activeCompany: MEMBERSHIP,
    permissions: [],
  });
});

describe('LoginScreen', () => {
  it('renders company code, username and password — and no email or sign-up', async () => {
    await renderWithProviders(<LoginScreen />);

    expect(screen.getByLabelText('Company code')).toBeOnTheScreen();
    expect(screen.getByLabelText('Username')).toBeOnTheScreen();
    expect(screen.getByLabelText('Password')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeOnTheScreen();
    expect(screen.queryByLabelText('Email')).toBeNull();
    // Public self-registration is gone.
    expect(screen.queryByRole('button', { name: 'Create one' })).toBeNull();
    expect(screen.queryByText(/forgot/i)).toBeNull();
  });

  it('blocks submission and shows field errors when the form is empty', async () => {
    await renderWithProviders(<LoginScreen />);

    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText('Company code is required.')).toBeOnTheScreen();
    expect(screen.getByText('Username is required.')).toBeOnTheScreen();
    expect(screen.getByText('Password is required.')).toBeOnTheScreen();
    expect(api.login).not.toHaveBeenCalled();
  });

  it('signs in with normalised values, stores the tokens and enters the company', async () => {
    api.login.mockResolvedValueOnce(AUTH_RESPONSE);
    await renderWithProviders(<LoginScreen />);

    await fillCompanyLogin(' step ', 'Admin01', 'Password123');
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(useAuthStore.getState().status).toBe('authenticated');
    });

    // React Query passes a second context argument; only the variables matter.
    expect(api.login.mock.calls[0]?.[0]).toEqual({
      companyCode: 'STEP',
      username: 'admin01',
      password: 'Password123',
    });
    await expect(loadTokens()).resolves.toEqual({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
    });
    // The company signed into becomes the active one.
    await expect(getActiveCompanyId()).resolves.toBe('company-step');
    // Navigation is the route guard's job; the screen must not race it.
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('shows a busy button while the request is in flight', async () => {
    let resolveLogin: (value: CompanyLoginResponse) => void = () => undefined;
    api.login.mockImplementationOnce(
      () =>
        new Promise<CompanyLoginResponse>((resolve) => {
          resolveLogin = resolve;
        }),
    );
    await renderWithProviders(<LoginScreen />);

    await fillCompanyLogin('STEP', 'admin01', 'Password123');
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled();
    });

    resolveLogin(AUTH_RESPONSE);
    await waitFor(() => {
      expect(useAuthStore.getState().status).toBe('authenticated');
    });
  });

  it.each([
    ['AUTH_COMPANY_NOT_FOUND', 404, "We couldn't find a company with that code."],
    ['AUTH_COMPANY_INACTIVE', 403, "This company's account is suspended. Contact support."],
    ['AUTH_INVALID_CREDENTIALS', 401, 'Incorrect username or password.'],
    ['AUTH_ACCOUNT_DISABLED', 403, 'Your account has been deactivated. Ask your administrator.'],
  ] as const)('maps %s to a friendly message and stays put', async (code, status, message) => {
    api.login.mockRejectedValueOnce(new ApiError('server wording', { code, status }));
    await renderWithProviders(<LoginScreen />);

    await fillCompanyLogin('STEP', 'admin01', 'Wrong-Password1');
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText(message)).toBeOnTheScreen();
    expect(useAuthStore.getState().status).toBe('unauthenticated');
  });

  it('reports a network failure without leaking transport detail', async () => {
    api.login.mockRejectedValueOnce(
      new ApiError('Unable to reach the server.', { code: 'NETWORK_ERROR' }),
    );
    await renderWithProviders(<LoginScreen />);

    await fillCompanyLogin('STEP', 'admin01', 'Password123');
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

  it('links to the platform admin sign-in', async () => {
    await renderWithProviders(<LoginScreen />);

    await fireEvent.press(screen.getByRole('button', { name: 'Platform admin login' }));

    expect(mockPush).toHaveBeenCalledWith('/platform-login');
  });
});

describe('PlatformLoginScreen', () => {
  beforeEach(() => {
    api.fetchMe.mockResolvedValue({
      user: PLATFORM_RESPONSE.user,
      companies: [],
      activeCompany: null,
      permissions: ['platform:company_create', 'platform:company_list'],
    });
  });

  it('validates before calling the API', async () => {
    await renderWithProviders(<PlatformLoginScreen />);

    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText('Username or email is required.')).toBeOnTheScreen();
    expect(api.platformLogin).not.toHaveBeenCalled();
  });

  it('signs a platform admin in with an identifier and password', async () => {
    api.platformLogin.mockResolvedValueOnce(PLATFORM_RESPONSE);
    await renderWithProviders(<PlatformLoginScreen />);

    await fireEvent.changeText(screen.getByLabelText('Username or email'), 'ops@example.com');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'Password123');
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(useAuthStore.getState().status).toBe('authenticated');
    });
    expect(api.platformLogin.mock.calls[0]?.[0]).toEqual({
      identifier: 'ops@example.com',
      password: 'Password123',
    });
    expect(useAuthStore.getState().user?.globalRole).toBe('SUPER_ADMIN');
  });

  it('shows the generic failure for a non-platform account', async () => {
    api.platformLogin.mockRejectedValueOnce(
      new ApiError('server wording', { code: 'AUTH_INVALID_CREDENTIALS', status: 401 }),
    );
    await renderWithProviders(<PlatformLoginScreen />);

    await fireEvent.changeText(screen.getByLabelText('Username or email'), 'admin01');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'Password123');
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText('Incorrect username or password.')).toBeOnTheScreen();
    expect(useAuthStore.getState().status).toBe('unauthenticated');
  });
});
