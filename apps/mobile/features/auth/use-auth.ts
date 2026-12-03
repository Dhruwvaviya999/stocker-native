/**
 * React bindings for the auth slice.
 *
 * Navigation is not driven from here: it follows the store's `AuthStatus`, so a
 * session created by a sign-in, restored at launch or dropped by the axios layer
 * all move the user for exactly the same reason.
 */

import { useMutation, useQueryClient, type UseMutationResult } from '@tanstack/react-query';
import { useEffect } from 'react';

import { retirePushRegistration } from '@/features/notifications';
import { getUserMessage, normalizeError } from '@/lib/api';
import { getRefreshToken } from '@/lib/auth';
import { markBoot } from '@/lib/boot-timing';
import { useNetworkStatus } from '@/lib/network';
import { useAuthStatus, useSessionVerified, type AuthStatus } from '@/store/auth-store';

import { login, logoutRequest, platformLogin } from './api';
import { type LoginValues, type PlatformLoginValues } from './schemas';
import {
  endSession,
  installAuthInterceptors,
  restoreSession,
  revalidateSession,
  startSession,
} from './session';
import { type AuthResponse, type CompanyLoginResponse } from './types';

/**
 * A mutation result plus a ready-to-render `errorMessage`, so a screen never has
 * to reach for the error funnel itself. `null` when there is nothing to report.
 */
export type AuthMutationResult<TVariables, TData> = UseMutationResult<TData, Error, TVariables> & {
  readonly errorMessage: string | null;
};

function toErrorMessage(error: Error | null): string | null {
  return error === null ? null : getUserMessage(normalizeError(error));
}

export function useLogin(): AuthMutationResult<LoginValues, CompanyLoginResponse> {
  const mutation = useMutation<CompanyLoginResponse, Error, LoginValues>({
    mutationFn: login,
    // Returning the promise keeps the mutation pending until the tokens are
    // stored, so nothing can observe "signed in" before the session exists.
    onSuccess: startSession,
  });

  return { ...mutation, errorMessage: toErrorMessage(mutation.error) };
}

/** Platform (SUPER_ADMIN) sign-in. Same session start; no company is selected. */
export function usePlatformLogin(): AuthMutationResult<PlatformLoginValues, AuthResponse> {
  const mutation = useMutation<AuthResponse, Error, PlatformLoginValues>({
    mutationFn: platformLogin,
    onSuccess: startSession,
  });

  return { ...mutation, errorMessage: toErrorMessage(mutation.error) };
}

export function useLogout(): AuthMutationResult<void, void> {
  const queryClient = useQueryClient();

  const mutation = useMutation<void, Error, void>({
    mutationFn: async () => {
      const refreshToken = await getRefreshToken();

      if (refreshToken) {
        try {
          await logoutRequest(refreshToken);
        } catch {
          // Revoking server-side is best effort: signing out has to work
          // offline and with an already-dead session. The local credentials go
          // either way, which is what actually ends the session on this device.
        }
      }

      // Stops this device receiving alerts for the account signing out. BEFORE
      // the tokens go, because retiring the address is an authenticated
      // request — and best effort, because signing out must work offline.
      // `retirePushRegistration` never throws and clears its local state first,
      // so a failed request cannot leave the app believing it is still
      // registered.
      await retirePushRegistration();

      // Cancels anything still in flight BEFORE the credentials go. Without
      // this, a dashboard request started a moment ago resolves after sign-out
      // and writes the previous user's figures into a cache the next user is
      // about to read.
      await queryClient.cancelQueries();

      // Clears tokens, stores, the session snapshot and every persisted cache.
      await endSession();

      // Security, not tidiness: every cached response belongs to the account
      // that just signed out. Left in place, the next person to sign in on this
      // device would see the previous user's data rendered from cache before
      // their own first request resolves.
      queryClient.clear();
    },
  });

  return { ...mutation, errorMessage: toErrorMessage(mutation.error) };
}

/**
 * Module-scoped rather than a ref: React 19 StrictMode mounts effects twice, so
 * the guard has to outlive the component instance to hold.
 */
let bootstrapStarted = false;

/**
 * Installs the axios seams and restores any stored session — once per app
 * launch, from the composition root. Returns the status the layouts navigate on.
 */
export function useAuthBootstrap(): AuthStatus {
  const status = useAuthStatus();

  useEffect(() => {
    if (bootstrapStarted) return;
    bootstrapStarted = true;

    markBoot('bootstrapStart');
    installAuthInterceptors();
    // `restoreSession` resolves the status itself and never rejects.
    void restoreSession().finally(() => {
      markBoot('sessionReady');
    });
  }, []);

  return status;
}

/**
 * Confirms an offline-restored session as soon as there is a network.
 *
 * The other half of the offline start. `restoreSession` will bring the app up
 * on locally stored state when there is no signal; this is what makes sure that
 * state does not go unchecked forever — the moment the API is reachable, the
 * server gets asked, and a session it no longer recognises ends here.
 *
 * Mounted once, at the root. Runs at most one request per reconnection because
 * `revalidateSession` returns immediately once the session is verified.
 */
export function useSessionRevalidation(): void {
  const status = useAuthStatus();
  const verified = useSessionVerified();
  const network = useNetworkStatus();

  useEffect(() => {
    if (status !== 'authenticated' || verified) return;
    if (network.state !== 'online') return;

    void revalidateSession();
  }, [status, verified, network.state]);
}
