/**
 * The single Axios instance.
 *
 * Three responsibilities beyond transport:
 *   1. unwrap the API envelope so callers receive the payload directly;
 *   2. convert every failure into an `ApiError` before it escapes;
 *   3. refresh an expired access token once, then replay the failed request.
 */

import axios, {
  type AxiosInstance,
  type AxiosRequestConfig,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios';

import { env } from '@/lib/env';
import { isApiSuccessEnvelope } from '@/types/api';

import { ApiError, normalizeError } from './errors';

/**
 * Auth seam. The session layer calls `setAuthTokenProvider(() => token)` once
 * and every request carries the header. Nothing in this file changes.
 */
export type TokenProvider = () => string | null | Promise<string | null>;

/**
 * Invoked when the session is gone: the server answered 401 and no refresh
 * could rescue it. Consumers use it to clear the session and route to sign-in.
 */
export type UnauthorizedHandler = (error: ApiError) => void | Promise<void>;

/**
 * Exchanges the stored refresh token for a new pair and persists it.
 * Resolves `true` only when new tokens were stored — anything else (expired
 * refresh token, network failure) is `false` and ends the session.
 */
export type TokenRefresher = () => Promise<boolean>;

/**
 * Supplies the company every company-scoped request acts on. Wired once by the
 * session layer, so no screen ever sets the header itself.
 */
export type CompanyProvider = () => string | null;

let tokenProvider: TokenProvider | null = null;
let unauthorizedHandler: UnauthorizedHandler | null = null;
let tokenRefresher: TokenRefresher | null = null;
let companyProvider: CompanyProvider | null = null;

export function setAuthTokenProvider(provider: TokenProvider): void {
  tokenProvider = provider;
}

export function clearAuthTokenProvider(): void {
  tokenProvider = null;
}

export function setCompanyProvider(provider: CompanyProvider): void {
  companyProvider = provider;
}

export function clearCompanyProvider(): void {
  companyProvider = null;
}

export function setUnauthorizedHandler(handler: UnauthorizedHandler): void {
  unauthorizedHandler = handler;
}

export function clearUnauthorizedHandler(): void {
  unauthorizedHandler = null;
}

export function setTokenRefresher(refresher: TokenRefresher | null): void {
  tokenRefresher = refresher;
}

export function clearTokenRefresher(): void {
  tokenRefresher = null;
}

/**
 * A request already replayed after a refresh. Extends Axios's own config type
 * rather than casting, and uses a string key on purpose: `mergeConfig` copies
 * unknown properties through, so the marker survives the replay and a second
 * 401 cannot start a refresh loop.
 */
interface RetryableRequestConfig extends InternalAxiosRequestConfig {
  __stockerAuthRetry?: boolean;
}

/**
 * Endpoints that must never trigger a refresh. A 401 from `/auth/login` means
 * "wrong password", not "expired token" — refreshing on it would loop.
 */
const AUTH_ENDPOINT_PATHS = ['/auth/login', '/auth/register', '/auth/refresh', '/auth/logout'];

function isAuthEndpointRequest(config: InternalAxiosRequestConfig): boolean {
  const url = config.url;
  if (!url) return false;

  // Works for both the relative paths callers pass and a fully qualified URL:
  // drop the query/hash and any trailing slash, then match the tail.
  const path = (url.split(/[?#]/)[0] ?? '').replace(/\/+$/, '').toLowerCase();
  return AUTH_ENDPOINT_PATHS.some((suffix) => path.endsWith(suffix));
}

export const apiClient: AxiosInstance = axios.create({
  baseURL: env.apiUrl,
  timeout: env.apiTimeoutMs,
  headers: {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  },
});

/** Header the API reads to decide which tenant a request acts on. */
const COMPANY_HEADER = 'X-Company-Id';

apiClient.interceptors.request.use(async (config: InternalAxiosRequestConfig) => {
  if (tokenProvider) {
    try {
      const token = await tokenProvider();
      if (token) {
        config.headers.set('Authorization', `Bearer ${token}`);
      }
    } catch (providerError) {
      // Send the request unauthenticated rather than rejecting with something
      // that is not an ApiError; the server's 401 is the meaningful signal.
      console.error('[api] auth token provider threw', providerError);
    }
  }

  // Attached centrally so no screen has to remember it, and so switching
  // company is a single state change rather than an audit of every call site.
  //
  // Only a HINT: the server verifies the caller's membership before honouring
  // it, so a stale or tampered value is refused rather than obeyed. Routes that
  // name their company in the path ignore this header entirely.
  if (companyProvider && !config.headers.has(COMPANY_HEADER)) {
    try {
      const companyId = companyProvider();
      if (companyId) {
        config.headers.set(COMPANY_HEADER, companyId);
      }
    } catch (providerError) {
      console.error('[api] company provider threw', providerError);
    }
  }

  return config;
});

/**
 * Single-flight refresh.
 *
 * Three screens firing three requests that all 401 must produce exactly one
 * call to `/auth/refresh` — otherwise the losers of the race present an
 * already-rotated refresh token and get logged out. Every 401 arriving while a
 * refresh is in progress awaits the same promise.
 */
let refreshPromise: Promise<boolean> | null = null;

function refreshOnce(refresher: TokenRefresher): Promise<boolean> {
  const inFlight = refreshPromise;
  if (inFlight) return inFlight;

  // Wrapped so a refresher that throws synchronously still yields a promise.
  const pending: Promise<boolean> = (async () => refresher())().finally(() => {
    // Identity-checked so this never clears a refresh started after ours.
    if (refreshPromise === pending) {
      refreshPromise = null;
    }
  });

  refreshPromise = pending;
  return pending;
}

/**
 * The API distinguishes `AUTH_TOKEN_EXPIRED` (refresh and retry) from
 * `AUTH_UNAUTHORIZED` (the session is gone), but neither code is in this
 * client's `ApiErrorCode` union, so both normalise to a plain 401. Attempting a
 * refresh on any non-auth 401 is therefore the rule: when the session really is
 * dead the refresher fails fast and we fall through to signing out.
 */
function shouldAttemptRefresh(error: ApiError, config: InternalAxiosRequestConfig): boolean {
  if (error.status !== 401) return false;

  const retryable: RetryableRequestConfig = config;
  if (retryable.__stockerAuthRetry === true) return false;

  return !isAuthEndpointRequest(config);
}

async function notifyUnauthorized(error: ApiError): Promise<void> {
  if (!unauthorizedHandler) return;
  // The handler is application code (sign-out, navigation). If it fails, the
  // caller must still see the original 401 — swapping in the handler's error
  // would break this file's "every rejection is an ApiError" contract and hide
  // the real cause.
  try {
    await unauthorizedHandler(error);
  } catch (handlerError) {
    console.error('[api] unauthorized handler threw', handlerError);
  }
}

apiClient.interceptors.response.use(
  (response: AxiosResponse<unknown>) => {
    // Unwrap `{ success: true, data }` so callers get the payload. Anything
    // that is not enveloped (a health probe returning plain text, a redirect)
    // passes through untouched.
    if (isApiSuccessEnvelope(response.data)) {
      response.data = response.data.data;
    }
    return response;
  },
  async (error: unknown) => {
    const apiError = normalizeError(error);
    const config = axios.isAxiosError(error) ? error.config : undefined;
    const refresher = tokenRefresher;

    if (refresher && config && shouldAttemptRefresh(apiError, config)) {
      let refreshed = false;
      try {
        refreshed = await refreshOnce(refresher);
      } catch (refreshError) {
        console.error('[api] token refresh threw', refreshError);
      }

      if (refreshed) {
        // Replayed through `apiClient` so the request interceptor attaches the
        // new token and the response interceptor unwraps the envelope.
        const retryConfig: RetryableRequestConfig = config;
        retryConfig.__stockerAuthRetry = true;
        return apiClient.request(retryConfig);
      }

      await notifyUnauthorized(apiError);
      return Promise.reject(apiError);
    }

    if (apiError.status === 401) {
      await notifyUnauthorized(apiError);
    }

    return Promise.reject(apiError);
  },
);

/* -------------------------------------------------------------------------- */
/* Typed helpers — each resolves to the unwrapped payload.                     */
/* -------------------------------------------------------------------------- */

export async function apiGet<T>(url: string, config?: AxiosRequestConfig): Promise<T> {
  const response = await apiClient.get<T>(url, config);
  return response.data;
}

export async function apiPost<T, TBody = unknown>(
  url: string,
  body?: TBody,
  config?: AxiosRequestConfig,
): Promise<T> {
  const response = await apiClient.post<T>(url, body, config);
  return response.data;
}

export async function apiPut<T, TBody = unknown>(
  url: string,
  body?: TBody,
  config?: AxiosRequestConfig,
): Promise<T> {
  const response = await apiClient.put<T>(url, body, config);
  return response.data;
}

export async function apiPatch<T, TBody = unknown>(
  url: string,
  body?: TBody,
  config?: AxiosRequestConfig,
): Promise<T> {
  const response = await apiClient.patch<T>(url, body, config);
  return response.data;
}

export async function apiDelete<T>(url: string, config?: AxiosRequestConfig): Promise<T> {
  const response = await apiClient.delete<T>(url, config);
  return response.data;
}
