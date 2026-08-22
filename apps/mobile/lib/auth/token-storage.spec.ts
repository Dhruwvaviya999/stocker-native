/**
 * The secure-storage abstraction (section 16): tokens live behind this module
 * and nowhere else, so these tests pin the contract every other layer relies on.
 */

import * as SecureStore from 'expo-secure-store';

import {
  clearTokens,
  getAccessToken,
  getRefreshToken,
  loadTokens,
  saveTokens,
} from './token-storage';

const ACCESS_TOKEN_KEY = 'stocker.accessToken';
const REFRESH_TOKEN_KEY = 'stocker.refreshToken';

const TOKENS = { accessToken: 'access-abc', refreshToken: 'refresh-xyz' } as const;

describe('token storage', () => {
  it('round-trips a token pair through SecureStore', async () => {
    await saveTokens({ ...TOKENS });

    await expect(loadTokens()).resolves.toEqual(TOKENS);
    await expect(getAccessToken()).resolves.toBe(TOKENS.accessToken);
    await expect(getRefreshToken()).resolves.toBe(TOKENS.refreshToken);
  });

  it('writes to SecureStore, never to AsyncStorage', async () => {
    await saveTokens({ ...TOKENS });

    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(ACCESS_TOKEN_KEY, TOKENS.accessToken);
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(REFRESH_TOKEN_KEY, TOKENS.refreshToken);
  });

  it('reports no session when nothing is stored', async () => {
    await expect(loadTokens()).resolves.toBeNull();
    await expect(getAccessToken()).resolves.toBeNull();
  });

  it('rejects half a pair — it can neither authenticate nor refresh', async () => {
    await SecureStore.setItemAsync(ACCESS_TOKEN_KEY, TOKENS.accessToken);

    await expect(loadTokens()).resolves.toBeNull();
  });

  it('clears both keys on sign-out', async () => {
    await saveTokens({ ...TOKENS });
    await clearTokens();

    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(ACCESS_TOKEN_KEY);
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(REFRESH_TOKEN_KEY);
    await expect(loadTokens()).resolves.toBeNull();
  });

  it('drops the orphan rather than leaving a credential behind when a write fails', async () => {
    const setItem = SecureStore.setItemAsync as jest.Mock;
    setItem
      .mockImplementationOnce(async () => undefined)
      .mockImplementationOnce(async () => {
        throw new Error('keychain unavailable');
      });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await saveTokens({ ...TOKENS });

    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(ACCESS_TOKEN_KEY);
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(REFRESH_TOKEN_KEY);
    consoleError.mockRestore();
  });

  it('never logs a token value, only that an operation failed', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockImplementationOnce(async () => {
      throw new Error('keychain locked');
    });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(getAccessToken()).resolves.toBeNull();

    const logged = consoleError.mock.calls.flat().join(' ');
    expect(logged).not.toContain(TOKENS.accessToken);
    expect(logged).toContain('failed to read the access token');
    consoleError.mockRestore();
  });
});
