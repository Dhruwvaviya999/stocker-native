import { create } from 'zustand';

// Type-only import: erased at compile time, so the store <-> feature pair never
// forms a runtime require cycle.
import type { AuthUser } from '@/features/auth';

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated';

export interface AuthState {
  /** Starts 'loading': the app cannot know the answer until storage is read. */
  status: AuthStatus;
  user: AuthUser | null;
  setSession: (user: AuthUser) => void;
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
  setSession: (user) => set({ status: 'authenticated', user }),
  clearSession: () => set({ status: 'unauthenticated', user: null }),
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

export interface AuthStoreActions {
  setSession: (user: AuthUser) => void;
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
  const { setSession, clearSession, setStatus } = useAuthStore.getState();
  return { setSession, clearSession, setStatus };
}
