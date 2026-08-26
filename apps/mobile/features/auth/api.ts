/**
 * Transport for the auth endpoints — no state, no storage, no navigation.
 *
 * `env.apiUrl` is the origin, and unlike `/health` these routes do sit under the
 * version prefix, so the full `/api/v1/...` path is written out. `apiPost` and
 * `apiGet` have already unwrapped the response envelope, so what arrives here is
 * the `data` payload; `parse` is what turns it from `unknown` into a real type.
 */

import { apiGet, apiPost, type RequestOptions } from '@/lib/api';

import { type LoginValues, type RegisterValues } from './schemas';
import {
  authResponseSchema,
  currentUserSchema,
  type AuthResponse,
  type CurrentUser,
} from './types';

const AUTH_BASE = '/api/v1/auth';

export async function login(values: LoginValues): Promise<AuthResponse> {
  const payload: unknown = await apiPost(`${AUTH_BASE}/login`, {
    email: values.email,
    password: values.password,
  });
  return authResponseSchema.parse(payload);
}

/**
 * `confirmPassword` is a form-only field: the API rejects unknown properties, so
 * the body is built explicitly rather than by forwarding `values`.
 */
export async function register(values: RegisterValues): Promise<AuthResponse> {
  const payload: unknown = await apiPost(`${AUTH_BASE}/register`, {
    name: values.name,
    email: values.email,
    password: values.password,
  });
  return authResponseSchema.parse(payload);
}

export async function refreshSession(refreshToken: string): Promise<AuthResponse> {
  const payload: unknown = await apiPost(`${AUTH_BASE}/refresh`, { refreshToken });
  return authResponseSchema.parse(payload);
}

/** Idempotent on the server; the response carries no payload worth parsing. */
export async function logoutRequest(refreshToken: string): Promise<void> {
  await apiPost(`${AUTH_BASE}/logout`, { refreshToken });
}

/**
 * The caller, their companies, and their permissions in whichever company the
 * Axios layer put on the request.
 *
 * The single source of session truth: one call at launch, one after a sign-in,
 * and one per company switch. No screen calls this — they read the stores.
 */
export async function fetchMe(options?: RequestOptions): Promise<CurrentUser> {
  const payload: unknown = await apiGet(`${AUTH_BASE}/me`, options);
  return currentUserSchema.parse(payload);
}
