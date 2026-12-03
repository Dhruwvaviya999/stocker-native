/**
 * Transport for the auth endpoints — no state, no storage, no navigation.
 *
 * `env.apiUrl` is the origin, and unlike `/health` these routes do sit under the
 * version prefix, so the full `/api/v1/...` path is written out. `apiPost` and
 * `apiGet` have already unwrapped the response envelope, so what arrives here is
 * the `data` payload; `parse` is what turns it from `unknown` into a real type.
 */

import { apiGet, apiPost, type RequestOptions } from '@/lib/api';

import { type LoginValues, type PlatformLoginValues } from './schemas';
import {
  authResponseSchema,
  companyLoginResponseSchema,
  currentUserSchema,
  type AuthResponse,
  type CompanyLoginResponse,
  type CurrentUser,
} from './types';

const AUTH_BASE = '/api/v1/auth';

/**
 * Company sign-in. The code and username are normalised here as well as in the
 * form schema, so any caller gets the server's rule: code uppercase, username
 * lowercase. The body is built explicitly — the API rejects unknown fields.
 */
export async function login(values: LoginValues): Promise<CompanyLoginResponse> {
  const payload: unknown = await apiPost(`${AUTH_BASE}/login`, {
    companyCode: values.companyCode.trim().toUpperCase(),
    username: values.username.trim().toLowerCase(),
    password: values.password,
  });
  return companyLoginResponseSchema.parse(payload);
}

/** Platform (SUPER_ADMIN) sign-in. Identifier is a username or an email. */
export async function platformLogin(values: PlatformLoginValues): Promise<AuthResponse> {
  const payload: unknown = await apiPost(`${AUTH_BASE}/platform/login`, {
    identifier: values.identifier.trim(),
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
