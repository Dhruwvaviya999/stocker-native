/**
 * The single Axios instance.
 *
 * Two responsibilities beyond transport:
 *   1. unwrap the API envelope so callers receive the payload directly;
 *   2. convert every failure into an `ApiError` before it escapes.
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
 * Auth seam. Phase 1 ships no auth, but the interceptor is already wired: when
 * auth lands, the session store calls `setAuthTokenProvider(() => token)` once
 * and every request carries the header. Nothing in this file changes.
 */
export type TokenProvider = () => string | null | Promise<string | null>;

/**
 * Invoked whenever the server answers 401. This is where refresh-token
 * handling hangs later; for now a consumer would use it to clear the session
 * and route to sign-in.
 */
export type UnauthorizedHandler = (error: ApiError) => void | Promise<void>;

let tokenProvider: TokenProvider | null = null;
let unauthorizedHandler: UnauthorizedHandler | null = null;

export function setAuthTokenProvider(provider: TokenProvider): void {
  tokenProvider = provider;
}

export function clearAuthTokenProvider(): void {
  tokenProvider = null;
}

export function setUnauthorizedHandler(handler: UnauthorizedHandler): void {
  unauthorizedHandler = handler;
}

export function clearUnauthorizedHandler(): void {
  unauthorizedHandler = null;
}

export const apiClient: AxiosInstance = axios.create({
  baseURL: env.apiUrl,
  timeout: env.apiTimeoutMs,
  headers: {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  },
});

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
  return config;
});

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

    if (apiError.status === 401 && unauthorizedHandler) {
      // The handler is application code (sign-out, token refresh). If it fails,
      // the caller must still see the original 401 — swapping in the handler's
      // error would break this file's "every rejection is an ApiError" contract
      // and hide the real cause.
      try {
        await unauthorizedHandler(apiError);
      } catch (handlerError) {
        console.error('[api] unauthorized handler threw', handlerError);
      }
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
