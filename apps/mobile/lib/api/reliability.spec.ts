/**
 * Transport reliability (sections 10-14, 52 and 78).
 *
 * Same harness as `client.spec.ts`: the real `apiClient` with only the adapter
 * replaced, so the interceptors under test are the ones that ship.
 */

import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';

import { setNetworkState } from '@/jest.setup';
import {
  getNetworkStatus,
  reportApiFailure,
  resetNetworkMonitorForTests,
  startNetworkMonitor,
} from '@/lib/network';
import type { ApiFailure, ApiSuccess } from '@/types/api';

import { apiGet, apiClient, apiPost, TIMEOUTS } from './client';
import { ApiError, normalizeError } from './errors';
import { mutationCertainty, unknownResultAdvice } from './outcome';
import { queryRetryPolicy } from '@/lib/query';

const originalAdapter = apiClient.defaults.adapter;

interface Reply {
  status?: number;
  body?: unknown;
  /** Throw this instead of answering — a transport failure. */
  transport?: 'timeout' | 'network' | 'cancel';
}

let replies: Reply[] = [];
let requests: InternalAxiosRequestConfig[] = [];

function envelope<T>(data: T): ApiSuccess<T> {
  return { success: true, data, timestamp: '2026-01-01T00:00:00.000Z', path: '/test' };
}

function failure(code: ApiFailure['error']['code'], message: string): ApiFailure {
  return {
    success: false,
    error: { code, message },
    timestamp: '2026-01-01T00:00:00.000Z',
    path: '/test',
  };
}

const queueAdapter: AxiosAdapter = async (config) => {
  requests.push(config as InternalAxiosRequestConfig);
  const reply = replies.shift() ?? { status: 200, body: envelope({ ok: true }) };

  if (reply.transport !== undefined) {
    // Shaped exactly as Axios shapes its own transport failures: no `response`,
    // and a `code` the normaliser reads.
    const codes = { timeout: 'ECONNABORTED', network: 'ERR_NETWORK', cancel: 'ERR_CANCELED' };
    throw Object.assign(new Error(reply.transport), {
      isAxiosError: true,
      config,
      code: codes[reply.transport],
      toJSON: () => ({}),
    });
  }

  const status = reply.status ?? 200;
  const response: AxiosResponse = {
    data: reply.body,
    status,
    statusText: String(status),
    headers: {},
    config,
  };

  if (status >= 200 && status < 300) return response;

  throw Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    config,
    response,
    toJSON: () => ({}),
  });
};

beforeEach(() => {
  replies = [];
  requests = [];
  apiClient.defaults.adapter = queueAdapter;
});

afterEach(() => {
  apiClient.defaults.adapter = originalAdapter;
  resetNetworkMonitorForTests();
});

/* -------------------------------------------------------------------------- */
/* Timeouts                                                                   */
/* -------------------------------------------------------------------------- */

describe('timeouts', () => {
  it('applies the app-wide timeout by default', async () => {
    await apiGet('/api/v1/anything');
    expect(requests[0]?.timeout).toBe(TIMEOUTS.default);
  });

  it('lets one request ask for a different budget', async () => {
    // Reports legitimately take longer than a document read; the startup call
    // gets less, because it holds the splash screen.
    await apiGet('/api/v1/reports/sales/summary', { timeoutMs: TIMEOUTS.report });
    expect(requests[0]?.timeout).toBe(TIMEOUTS.report);
  });

  it('keeps every budget inside half a minute', () => {
    // A request nobody is told about is a request the user is waiting out.
    for (const value of Object.values(TIMEOUTS)) {
      expect(value).toBeGreaterThan(0);
      expect(value).toBeLessThanOrEqual(30_000);
    }
    expect(TIMEOUTS.boot).toBeLessThanOrEqual(TIMEOUTS.default);
  });

  it('turns an aborted-by-timeout request into a TIMEOUT error', async () => {
    replies = [{ transport: 'timeout' }];

    await expect(apiGet('/api/v1/anything')).rejects.toMatchObject({ code: 'TIMEOUT' });
  });
});

/* -------------------------------------------------------------------------- */
/* Request ids                                                                */
/* -------------------------------------------------------------------------- */

describe('request ids', () => {
  it('stamps every request with one', async () => {
    await apiGet('/api/v1/anything');

    const id = requests[0]?.headers.get('X-Request-Id');
    expect(typeof id).toBe('string');
    expect(String(id)).toMatch(/^[A-Za-z0-9]{16}$/);
  });

  it('gives two requests two different ids', async () => {
    await apiGet('/api/v1/one');
    await apiGet('/api/v1/two');

    expect(requests[0]?.headers.get('X-Request-Id')).not.toBe(
      requests[1]?.headers.get('X-Request-Id'),
    );
  });

  it('never carries anything the caller supplied into a log', async () => {
    // A client-chosen id would end up in the server's logs verbatim. The header
    // is generated here and the server sanitises what it accepts as well.
    await apiGet('/api/v1/anything');
    const id = String(requests[0]?.headers.get('X-Request-Id'));
    expect(id).not.toMatch(/[^A-Za-z0-9]/);
  });
});

/* -------------------------------------------------------------------------- */
/* Cancellation                                                               */
/* -------------------------------------------------------------------------- */

describe('cancellation', () => {
  it('passes an abort signal through to the transport', async () => {
    const controller = new AbortController();
    await apiGet('/api/v1/anything', { signal: controller.signal });

    expect(requests[0]?.signal).toBe(controller.signal);
  });

  it('reports an abort as CANCELLED, never as a network failure', async () => {
    // "No connection" for something the app itself cancelled would send
    // somebody to check their Wi-Fi over a search box they retyped.
    replies = [{ transport: 'cancel' }];

    const error = await apiGet('/api/v1/anything').catch((e: unknown) => normalizeError(e));

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('CANCELLED');
    expect((error as ApiError).isCancelled).toBe(true);
    expect((error as ApiError).isNetworkError).toBe(false);
  });

  it('does not treat a cancellation as evidence about connectivity', async () => {
    replies = [{ transport: 'cancel' }];

    await apiGet('/api/v1/anything').catch(() => undefined);

    expect(getNetworkStatus().state).toBe('online');
  });
});

/* -------------------------------------------------------------------------- */
/* Network reporting                                                          */
/* -------------------------------------------------------------------------- */

describe('what the transport tells the network monitor', () => {
  it('reports contact for a SERVER error, because the packet made it there', async () => {
    reportApiFailure();
    expect(getNetworkStatus().state).toBe('reconnecting');

    replies = [{ status: 500, body: failure('INTERNAL_SERVER_ERROR', 'boom') }];
    await apiGet('/api/v1/anything').catch(() => undefined);

    expect(getNetworkStatus().state).toBe('online');
  });

  it('reports a failure only when nothing came back at all', async () => {
    replies = [{ transport: 'network' }];
    await apiGet('/api/v1/anything').catch(() => undefined);

    expect(getNetworkStatus().state).toBe('reconnecting');
  });
});

/* -------------------------------------------------------------------------- */
/* Retry policy                                                               */
/* -------------------------------------------------------------------------- */

describe('retry policy', () => {
  const { shouldRetry, MAX_QUERY_RETRIES } = queryRetryPolicy;

  it('retries what a retry can fix', () => {
    expect(shouldRetry(0, new ApiError('x', { code: 'TIMEOUT' }))).toBe(true);
    expect(shouldRetry(0, new ApiError('x', { code: 'NETWORK_ERROR' }))).toBe(true);
    expect(shouldRetry(0, new ApiError('x', { code: 'INTERNAL_SERVER_ERROR', status: 500 }))).toBe(
      true,
    );
    expect(shouldRetry(0, new ApiError('x', { code: 'SERVICE_UNAVAILABLE', status: 503 }))).toBe(
      true,
    );
  });

  it('never retries a client error or a business rule', () => {
    // Every one of these fails identically on every attempt, and a stock
    // refusal retried behind a spinner is a refusal nobody gets told about.
    const refusals = [
      new ApiError('x', { code: 'BAD_REQUEST', status: 400 }),
      new ApiError('x', { code: 'UNAUTHORIZED', status: 401 }),
      new ApiError('x', { code: 'FORBIDDEN', status: 403 }),
      new ApiError('x', { code: 'NOT_FOUND', status: 404 }),
      new ApiError('x', { code: 'CONFLICT', status: 409 }),
      new ApiError('x', { code: 'VALIDATION_ERROR', status: 422 }),
      new ApiError('x', { code: 'INSUFFICIENT_STOCK', status: 409 }),
      new ApiError('x', { code: 'IDEMPOTENCY_KEY_REUSED', status: 409 }),
      new ApiError('x', { code: 'RATE_LIMITED', status: 429 }),
    ];

    for (const error of refusals) {
      expect(shouldRetry(0, error)).toBe(false);
    }
  });

  it('never retries something the app itself cancelled', () => {
    // Retrying would resurrect exactly the request that was superseded.
    expect(shouldRetry(0, new ApiError('x', { code: 'CANCELLED' }))).toBe(false);
  });

  it('stops after the bounded number of attempts', () => {
    expect(shouldRetry(MAX_QUERY_RETRIES, new ApiError('x', { code: 'TIMEOUT' }))).toBe(false);
  });

  it('ignores anything that is not an ApiError', () => {
    expect(shouldRetry(0, new Error('boom'))).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* Unknown mutation results                                                   */
/* -------------------------------------------------------------------------- */

describe('mutationCertainty', () => {
  it('is UNKNOWN for a timeout — the server may have finished the job', () => {
    expect(mutationCertainty(new ApiError('x', { code: 'TIMEOUT' }))).toBe('unknown');
  });

  it('is UNKNOWN for a 5xx, which can be thrown after a partial write', () => {
    expect(mutationCertainty(new ApiError('x', { code: 'INTERNAL_SERVER_ERROR', status: 500 }))).toBe(
      'unknown',
    );
    expect(mutationCertainty(new ApiError('x', { code: 'SERVICE_UNAVAILABLE', status: 504 }))).toBe(
      'unknown',
    );
  });

  it('is UNAPPLIED for every refusal the server chose to send', () => {
    for (const code of [
      'INSUFFICIENT_STOCK',
      'SALE_INVALID_STATUS',
      'RECEIVING_EXCEEDS_ORDERED',
      'IDEMPOTENCY_KEY_REUSED',
      'TRANSACTION_UNAVAILABLE',
      'VARIANT_INACTIVE',
      'PERMISSION_DENIED',
    ] as const) {
      expect(mutationCertainty(new ApiError('x', { code }))).toBe('unapplied');
    }
  });

  it('is UNKNOWN for a network failure that MIGHT have been sent', () => {
    expect(mutationCertainty(new ApiError('x', { code: 'NETWORK_ERROR' }))).toBe('unknown');
  });

  it('is UNAPPLIED for a network failure dispatched while KNOWN to be offline', () => {
    // The one transport failure we can be certain about: it never left the
    // device, so nothing can have happened on the server.
    const error = new ApiError('x', { code: 'NETWORK_ERROR', dispatchedOffline: true });
    expect(mutationCertainty(error)).toBe('unapplied');
  });

  it('offers advice that names the safe next step', () => {
    expect(unknownResultAdvice(true)).toContain('not be recorded twice');
    expect(unknownResultAdvice(false)).toContain('Check before trying again');
  });
});

/* -------------------------------------------------------------------------- */
/* Dispatch state                                                             */
/* -------------------------------------------------------------------------- */

describe('offline dispatch marking', () => {
  it('is false while the API is merely unreachable, so the result stays UNKNOWN', async () => {
    // `reconnecting` is not `offline`: the device has a path, so a packet could
    // still have got through and been acted on.
    reportApiFailure();

    replies = [{ transport: 'network' }];
    const error = await apiPost('/api/v1/inventory/stock-out', {}).catch((e: unknown) =>
      normalizeError(e),
    );

    expect((error as ApiError).dispatchedOffline).toBe(false);
    expect(mutationCertainty(error)).toBe('unknown');
  });

  it('is true when the device had no connection, so nothing can have happened', async () => {
    // The interceptor records the belief BEFORE the attempt. This is what turns
    // "we cannot tell" into "nothing was changed" on the screen.
    const stop = startNetworkMonitor();
    await Promise.resolve();
    setNetworkState({ isConnected: false });
    expect(getNetworkStatus().isOffline).toBe(true);

    replies = [{ transport: 'network' }];
    const error = await apiPost('/api/v1/inventory/stock-out', {}).catch((e: unknown) =>
      normalizeError(e),
    );

    expect((error as ApiError).dispatchedOffline).toBe(true);
    expect(mutationCertainty(error)).toBe('unapplied');
    stop();
  });
});
