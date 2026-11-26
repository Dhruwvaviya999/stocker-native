/**
 * The single Axios instance.
 *
 * Six responsibilities beyond transport:
 *   1. unwrap the API envelope so callers receive the payload directly;
 *   2. convert every failure into an `ApiError` before it escapes;
 *   3. refresh an expired access token once, then replay the failed request;
 *   4. stamp every request with an id the server logs, so one line in a phone's
 *      console and one line in the API's can be matched up;
 *   5. tell the network monitor what actually happened on the wire — this is
 *      where the app's real connectivity knowledge comes from;
 *   6. record whether the device was already known to be offline when a request
 *      was dispatched, which is what lets a failed mutation be reported as
 *      "nothing happened" rather than "we cannot tell".
 */

import axios, {
  type AxiosInstance,
  type AxiosRequestConfig,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios';

import { env } from '@/lib/env';
import { createLogger } from '@/lib/logger';
import { getNetworkStatus, reportApiFailure, reportApiSuccess } from '@/lib/network/monitor';
import { randomToken } from '@/lib/random';
import { isApiSuccessEnvelope } from '@/types/api';

import { ApiError, normalizeError } from './errors';

const log = createLogger('api');

/**
 * Request timeouts, in milliseconds.
 *
 * `default` is the app-wide value from the environment (15s unless overridden),
 * chosen against a 3G-in-a-warehouse baseline rather than an office Wi-Fi one:
 * short enough that a dead server is obvious within one breath, long enough
 * that a slow-but-working network is not cut off mid-answer. Note that what a
 * user actually waits is this multiplied by the retry count, so this number —
 * not the backoff — is the one to change if a failure feels slow.
 *
 * The two overrides exist because two request classes have genuinely different
 * shapes, not because somebody wanted more headroom:
 *
 *   `boot`     the startup `/auth/me`. It holds the splash screen, so it gets a
 *              tighter budget — a user on a dead network should reach a usable
 *              (offline) app quickly rather than stare at a logo.
 *   `report`   server-side aggregations over a date range. These legitimately
 *              take longer than a document read, and cutting one off at 15s
 *              would make the reports screen unusable on real data while the
 *              server was still working.
 *
 * Nothing here is minutes long. A request that cannot answer within half a
 * minute is one the user should be told about, not one to wait out.
 */
export const TIMEOUTS = {
  default: env.apiTimeoutMs,
  boot: Math.min(env.apiTimeoutMs, 8_000),
  report: Math.max(env.apiTimeoutMs, 30_000),
} as const;

/** Header the API echoes into its own logs. See the API's `RequestIdMiddleware`. */
const REQUEST_ID_HEADER = 'X-Request-Id';

/** 16 alphanumerics: short enough to read aloud, wide enough not to collide. */
const REQUEST_ID_LENGTH = 16;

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
  /**
   * Whether the app already believed it had no connection when this request was
   * handed to axios.
   *
   * Survives `mergeConfig` for the same reason the retry marker does, which
   * matters here: the replay after a token refresh must carry the dispatch
   * conditions of the attempt that actually failed.
   */
  __stockerDispatchedOffline?: boolean;
}

/**
 * Endpoints that must never trigger a refresh. A 401 from `/auth/login` means
 * "wrong password", not "expired token" — refreshing on it would loop.
 */
const AUTH_ENDPOINT_PATHS = [
  '/auth/login',
  '/auth/platform/login',
  '/auth/refresh',
  '/auth/logout',
];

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
  // Recorded BEFORE the attempt, because afterwards the answer has changed: a
  // request that fails and flips the monitor to offline would otherwise look as
  // though it had been sent while offline, and be wrongly reported as one that
  // never left the device.
  const dispatched: RetryableRequestConfig = config;
  dispatched.__stockerDispatchedOffline = getNetworkStatus().isOffline;

  // Correlates this request with the server's log line for it. Generated per
  // attempt, so a replay after a token refresh is visibly its own request.
  if (!config.headers.has(REQUEST_ID_HEADER)) {
    config.headers.set(REQUEST_ID_HEADER, randomToken(REQUEST_ID_LENGTH));
  }

  if (tokenProvider) {
    try {
      const token = await tokenProvider();
      if (token) {
        config.headers.set('Authorization', `Bearer ${token}`);
      }
    } catch (providerError) {
      // Send the request unauthenticated rather than rejecting with something
      // that is not an ApiError; the server's 401 is the meaningful signal.
      log.error('auth token provider threw', { error: providerError });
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
      log.error('company provider threw', { error: providerError });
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

/**
 * Re-stamps an error with the dispatch conditions its config recorded.
 *
 * `normalizeError` is shared with callers that have no config to consult, so
 * the flag is applied here rather than threaded through it. Returns the same
 * instance when there is nothing to add, so identity is preserved on the common
 * path.
 */
function withDispatchState(error: ApiError, dispatchedOffline: boolean): ApiError {
  if (!dispatchedOffline || error.dispatchedOffline) return error;

  return new ApiError(error.message, {
    code: error.code,
    status: error.status,
    details: error.details,
    cause: error.cause,
    dispatchedOffline: true,
  });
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
    log.error('unauthorized handler threw', { error: handlerError });
  }
}

apiClient.interceptors.response.use(
  (response: AxiosResponse<unknown>) => {
    // The server answered, so the network works. This is the app's cheapest and
    // most reliable connectivity signal: it costs nothing extra and it is a
    // fact, rather than an opinion held by the operating system.
    reportApiSuccess();

    // Unwrap `{ success: true, data }` so callers get the payload. Anything
    // that is not enveloped (a health probe returning plain text, a redirect)
    // passes through untouched.
    if (isApiSuccessEnvelope(response.data)) {
      response.data = response.data.data;
    }
    return response;
  },
  async (error: unknown) => {
    const config = axios.isAxiosError(error) ? error.config : undefined;
    const dispatchedOffline =
      (config as RetryableRequestConfig | undefined)?.__stockerDispatchedOffline === true;

    const apiError = withDispatchState(normalizeError(error), dispatchedOffline);

    // A 500 is still an answer: the packet made it there and back, so this is
    // reported as contact rather than as a network failure. Only a transport
    // failure — no status at all — is evidence about connectivity, and a
    // cancellation is evidence about nothing, because the app caused it.
    if (apiError.status !== undefined) {
      reportApiSuccess();
    } else if (apiError.isTransportFailure) {
      reportApiFailure();
    }

    // The shape of the failure and the id that ties it to the server's own log
    // line — and nothing else. No URL with an id in it, no body, no headers.
    // A cancellation is not a failure and is not worth a line.
    if (!apiError.isCancelled) {
      log.debug('request failed', {
        code: apiError.code,
        status: apiError.status,
        method: config?.method,
        requestId: config?.headers?.get?.(REQUEST_ID_HEADER),
      });
    }

    const refresher = tokenRefresher;

    if (refresher && config && shouldAttemptRefresh(apiError, config)) {
      let refreshed = false;
      try {
        refreshed = await refreshOnce(refresher);
      } catch (refreshError) {
        log.error('token refresh threw', { error: refreshError });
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

/**
 * The only per-request knobs a feature module may turn.
 *
 * Deliberately NOT `AxiosRequestConfig`. Handing feature code the whole axios
 * surface is how headers, base URLs and `validateStatus` start being set from
 * seventy call sites; these two options are the only ones a caller has ever
 * legitimately needed, and both are about time rather than about transport.
 */
export interface RequestOptions {
  /**
   * Aborts the request.
   *
   * React Query hands one to every `queryFn`, and passing it through is what
   * makes a superseded search, an unmounted screen or a closed scanner sheet
   * stop costing bandwidth — and, more importantly, stop being able to resolve
   * into a context that has moved on.
   */
  signal?: AbortSignal | undefined;
  /** Overrides {@link TIMEOUTS}.default for this request only. */
  timeoutMs?: number | undefined;
}

function toConfig(options?: RequestOptions): AxiosRequestConfig | undefined {
  if (options === undefined) return undefined;

  const config: AxiosRequestConfig = {};
  if (options.signal !== undefined) config.signal = options.signal;
  if (options.timeoutMs !== undefined) config.timeout = options.timeoutMs;
  return config;
}

export async function apiGet<T>(url: string, options?: RequestOptions): Promise<T> {
  const response = await apiClient.get<T>(url, toConfig(options));
  return response.data;
}

export async function apiPost<T, TBody = unknown>(
  url: string,
  body?: TBody,
  options?: RequestOptions,
): Promise<T> {
  const response = await apiClient.post<T>(url, body, toConfig(options));
  return response.data;
}

export async function apiPut<T, TBody = unknown>(
  url: string,
  body?: TBody,
  options?: RequestOptions,
): Promise<T> {
  const response = await apiClient.put<T>(url, body, toConfig(options));
  return response.data;
}

export async function apiPatch<T, TBody = unknown>(
  url: string,
  body?: TBody,
  options?: RequestOptions,
): Promise<T> {
  const response = await apiClient.patch<T>(url, body, toConfig(options));
  return response.data;
}

export async function apiDelete<T>(url: string, options?: RequestOptions): Promise<T> {
  const response = await apiClient.delete<T>(url, toConfig(options));
  return response.data;
}
