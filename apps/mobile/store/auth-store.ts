import { create } from 'zustand';

// Type-only import: erased at compile time, so the store <-> feature pair never
// forms a runtime require cycle.
import type { AuthUser } from '@/features/auth';

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated';

export interface AuthState {
  /** Starts 'loading': the app cannot know the answer until storage is read. */
  status: AuthStatus;
  user: AuthUser | null;
  /**
   * Whether the SERVER has confirmed this session in the current app run.
   *
   * `false` means the app is running on locally stored state that has not been
   * checked — the offline cold start. Everything renders, nothing is trusted:
   * the server still authorises every request, so an unverified session that
   * turns out to be dead simply gets refused and signed out the moment there is
   * a network. The flag exists so the UI can say so, and so the app knows to
   * revalidate when connectivity returns.
   */
  verified: boolean;
  setSession: (user: AuthUser) => void;
  /** A session restored from the device and not yet confirmed. See `verified`. */
  setUnverifiedSession: (user: AuthUser | null) => void;
  clearSession: () => void;
  setStatus: (status: AuthStatus) => void;
}

/**
 * Session state for the UI — who is signed in, and whether we know yet.
 *
 * NO TOKENS LIVE HERE. Credentials belong to `@/lib/auth/token-storage`; this
 * store exists so screens can render off a session without ever holding one.
 */
export const useAuthStore = create<AuthState>()((set) => ({
  status: 'loading',
  user: null,
  verified: false,
  setSession: (user) => set({ status: 'authenticated', user, verified: true }),
  setUnverifiedSession: (user) => set({ status: 'authenticated', user, verified: false }),
  clearSession: () => set({ status: 'unauthenticated', user: null, verified: false }),
  setStatus: (status) => set({ status }),
}));

/**
 * Narrow selectors. A screen that only needs the status must not re-render when
 * the user object is replaced, and vice versa.
 */
export function useAuthStatus(): AuthStatus {
  return useAuthStore((state) => state.status);
}

export function useCurrentUser(): AuthUser | null {
  return useAuthStore((state) => state.user);
}

/** Whether the server has confirmed this session in this app run. */
export function useSessionVerified(): boolean {
  return useAuthStore((state) => state.verified);
}

export interface AuthStoreActions {
  setSession: (user: AuthUser) => void;
  setUnverifiedSession: (user: AuthUser | null) => void;
  clearSession: () => void;
  setStatus: (status: AuthStatus) => void;
}

/**
 * Actions for callers that are not React components — the Axios layer clears
 * the session from an interceptor, where a hook cannot be used. The action
 * identities are stable for the store's lifetime, so this is safe to call
 * on every invocation rather than caching the result.
 */
export function getAuthStoreActions(): AuthStoreActions {
  const { setSession, setUnverifiedSession, clearSession, setStatus } = useAuthStore.getState();
  return { setSession, setUnverifiedSession, clearSession, setStatus };
}

/** The verification flag, for non-React callers such as the session bridge. */
export function isSessionVerified(): boolean {
  return useAuthStore.getState().verified;
}
