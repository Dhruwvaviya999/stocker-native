/**
 * Sign-out from the Settings screen (section 25).
 *
 * The requirement is a chain, and every link is asserted here: revoke the
 * session server-side, clear the credentials, clear the auth state, and clear
 * the query cache — the last one because every cached response belongs to the
 * account that just left the device.
 */

import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import SettingsScreen from '@/app/(app)/(tabs)/settings';
import { loadTokens, saveTokens } from '@/lib/auth';
import { useAuthStore } from '@/store/auth-store';
import { createTestQueryClient, renderWithProviders } from '@/test-utils';

import type { AuthUser } from './types';

jest.mock('@/features/auth/api', () => ({
  login: jest.fn(),
  register: jest.fn(),
  refreshSession: jest.fn(),
  logoutRequest: jest.fn(),
  fetchMe: jest.fn(),
}));

const api = jest.requireMock('@/features/auth/api') as { logoutRequest: jest.Mock };

const USER: AuthUser = {
  id: 'user-1',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  role: 'STAFF',
  isActive: true,
};

async function signIn(): Promise<void> {
  await saveTokens({ accessToken: 'access-1', refreshToken: 'refresh-1' });
  useAuthStore.setState({ status: 'authenticated', user: USER });
}

describe('signing out', () => {
  it('shows the signed-in account', async () => {
    await signIn();

    await renderWithProviders(<SettingsScreen />);

    expect(screen.getByText('Ada Lovelace')).toBeOnTheScreen();
    expect(screen.getByText('ada@example.com')).toBeOnTheScreen();
    expect(screen.getByText('Staff')).toBeOnTheScreen();
  });

  it('revokes the session, clears the credentials, the state and the cache', async () => {
    await signIn();
    api.logoutRequest.mockResolvedValueOnce(undefined);

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(['products'], [{ id: 'p1' }]);

    await renderWithProviders(<SettingsScreen />, { queryClient });
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));

    await waitFor(() => {
      expect(useAuthStore.getState().status).toBe('unauthenticated');
    });

    expect(api.logoutRequest).toHaveBeenCalledWith('refresh-1');
    await expect(loadTokens()).resolves.toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
    // The previous user's data must not be readable by whoever signs in next.
    expect(queryClient.getQueryData(['products'])).toBeUndefined();
  });

  it('still signs out locally when the revoke call fails', async () => {
    await signIn();
    api.logoutRequest.mockRejectedValueOnce(new Error('offline'));

    await renderWithProviders(<SettingsScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));

    await waitFor(() => {
      expect(useAuthStore.getState().status).toBe('unauthenticated');
    });

    await expect(loadTokens()).resolves.toBeNull();
  });

  it('is safe to call with no stored refresh token', async () => {
    useAuthStore.setState({ status: 'authenticated', user: USER });

    await renderWithProviders(<SettingsScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));

    await waitFor(() => {
      expect(useAuthStore.getState().status).toBe('unauthenticated');
    });

    // Nothing to revoke, so no pointless request.
    expect(api.logoutRequest).not.toHaveBeenCalled();
  });
});
