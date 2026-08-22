/**
 * The Axios auth seams (sections 18 and 19).
 *
 * The real `apiClient` is exercised — interceptors, envelope unwrapping and all
 * — with only the transport adapter replaced, so what passes here is the code
 * that ships rather than a re-implementation of it.
 */

import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';

import type { ApiFailure, ApiSuccess } from '@/types/api';

import {
  apiClient,
  apiGet,
  clearAuthTokenProvider,
  clearCompanyProvider,
  clearTokenRefresher,
  clearUnauthorizedHandler,
  setAuthTokenProvider,
  setCompanyProvider,
  setTokenRefresher,
  setUnauthorizedHandler,
} from './client';
import { ApiError } from './errors';

/** Sequenced adapter replies, so a test can say "401 first, then 200". */
interface Reply {
  status: number;
  body: unknown;
}

const originalAdapter = apiClient.defaults.adapter;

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

/**
 * Resolves with whatever status the queue holds and lets Axios itself decide
 * whether that is a rejection — the same `validateStatus` path a real response
 * takes, so the interceptors see exactly what they would in production.
 */
const queueAdapter: AxiosAdapter = async (config) => {
  requests.push(config as InternalAxiosRequestConfig);
  const reply = replies.shift() ?? { status: 200, body: envelope({ ok: true }) };

  const response: AxiosResponse = {
    data: reply.body,
    status: reply.status,
    statusText: String(reply.status),
    headers: {},
    config,
  };

  if (reply.status >= 200 && reply.status < 300) {
    return response;
  }
  // Mirrors Axios's own settle(): a non-2xx becomes a rejection carrying the response.
  const error = Object.assign(new Error(`Request failed with status code ${reply.status}`), {
    isAxiosError: true,
    config,
    response,
    toJSON: () => ({}),
  });
  throw error;
};

beforeEach(() => {
  replies = [];
  requests = [];
  apiClient.defaults.adapter = queueAdapter;
});

afterEach(() => {
  apiClient.defaults.adapter = originalAdapter;
  clearAuthTokenProvider();
  clearCompanyProvider();
  clearTokenRefresher();
  clearUnauthorizedHandler();
});

describe('request interceptor', () => {
  it('attaches the access token as a Bearer header', async () => {
    setAuthTokenProvider(() => 'access-token-1');
    replies = [{ status: 200, body: envelope({ id: 'u1' }) }];

    await apiGet('/api/v1/auth/me');

    expect(requests[0]?.headers.get('Authorization')).toBe('Bearer access-token-1');
  });

  it('sends the request unauthenticated when there is no token', async () => {
    setAuthTokenProvider(() => null);
    replies = [{ status: 200, body: envelope({ ok: true }) }];

    await apiGet('/api/v1/health');

    expect(requests[0]?.headers.get('Authorization')).toBeFalsy();
  });

  it('attaches the active company centrally, so no screen has to', async () => {
    setCompanyProvider(() => 'company-a');
    replies = [{ status: 200, body: envelope({ ok: true }) }];

    await apiGet('/api/v1/products');

    expect(requests[0]?.headers.get('X-Company-Id')).toBe('company-a');
  });

  it('omits the company header when none is selected', async () => {
    setCompanyProvider(() => null);
    replies = [{ status: 200, body: envelope({ ok: true }) }];

    await apiGet('/api/v1/auth/me');

    expect(requests[0]?.headers.get('X-Company-Id')).toBeFalsy();
  });

  it('reads the company per request, so a switch needs no re-wiring', async () => {
    let active = 'company-a';
    setCompanyProvider(() => active);
    replies = [
      { status: 200, body: envelope({ ok: true }) },
      { status: 200, body: envelope({ ok: true }) },
    ];

    await apiGet('/api/v1/products');
    active = 'company-b';
    await apiGet('/api/v1/products');

    expect(requests[0]?.headers.get('X-Company-Id')).toBe('company-a');
    expect(requests[1]?.headers.get('X-Company-Id')).toBe('company-b');
  });

  it('does not override a company a caller set explicitly', async () => {
    setCompanyProvider(() => 'company-a');
    replies = [{ status: 200, body: envelope({ ok: true }) }];

    await apiClient.get('/api/v1/products', { headers: { 'X-Company-Id': 'company-b' } });

    expect(requests[0]?.headers.get('X-Company-Id')).toBe('company-b');
  });

  it('carries the company through a refresh and onto the replayed request', async () => {
    setAuthTokenProvider(() => 'token');
    setCompanyProvider(() => 'company-a');
    setTokenRefresher(async () => true);

    replies = [
      { status: 401, body: failure('UNAUTHORIZED', 'expired') },
      { status: 200, body: envelope({ ok: true }) },
    ];

    await apiGet('/api/v1/products');

    // The retry must stay scoped to the same tenant, or it would run against
    // whatever the client had selected by the time the refresh finished.
    expect(requests).toHaveLength(2);
    expect(requests[1]?.headers.get('X-Company-Id')).toBe('company-a');
  });
});

describe('response interceptor', () => {
  it('unwraps the success envelope so callers get the payload', async () => {
    replies = [{ status: 200, body: envelope({ id: 'u1', name: 'Ada' }) }];

    await expect(apiGet('/api/v1/auth/me')).resolves.toEqual({ id: 'u1', name: 'Ada' });
  });

  it('turns a failure envelope into an ApiError carrying the server code', async () => {
    replies = [{ status: 409, body: failure('CONFLICT', 'An account with this email exists.') }];

    await expect(apiGet('/api/v1/auth/me')).rejects.toMatchObject({
      name: 'ApiError',
      code: 'CONFLICT',
      status: 409,
    });
  });
});

describe('401 handling', () => {
  it('refreshes once and replays the original request', async () => {
    let token = 'expired';
    setAuthTokenProvider(() => token);
    setTokenRefresher(async () => {
      token = 'fresh';
      return true;
    });

    replies = [
      { status: 401, body: failure('UNAUTHORIZED', 'Your session has expired.') },
      { status: 200, body: envelope({ id: 'u1' }) },
    ];

    await expect(apiGet('/api/v1/products')).resolves.toEqual({ id: 'u1' });

    expect(requests).toHaveLength(2);
    expect(requests[0]?.headers.get('Authorization')).toBe('Bearer expired');
    expect(requests[1]?.headers.get('Authorization')).toBe('Bearer fresh');
  });

  it('issues ONE refresh for several requests that 401 at the same time', async () => {
    setAuthTokenProvider(() => 'expired');

    let refreshCalls = 0;
    setTokenRefresher(async () => {
      refreshCalls += 1;
      // A real refresh is a network round trip; yielding here is what would let
      // a second caller slip in if the single-flight lock were missing.
      await new Promise((resolve) => setTimeout(resolve, 10));
      return true;
    });

    replies = [
      { status: 401, body: failure('UNAUTHORIZED', 'expired') },
      { status: 401, body: failure('UNAUTHORIZED', 'expired') },
      { status: 401, body: failure('UNAUTHORIZED', 'expired') },
      { status: 200, body: envelope({ n: 1 }) },
      { status: 200, body: envelope({ n: 2 }) },
      { status: 200, body: envelope({ n: 3 }) },
    ];

    const results = await Promise.all([
      apiGet('/api/v1/a'),
      apiGet('/api/v1/b'),
      apiGet('/api/v1/c'),
    ]);

    expect(refreshCalls).toBe(1);
    expect(results).toHaveLength(3);
  });

  it('signs the user out when the refresh fails', async () => {
    setAuthTokenProvider(() => 'expired');
    setTokenRefresher(async () => false);

    const onUnauthorized = jest.fn();
    setUnauthorizedHandler(onUnauthorized);

    replies = [{ status: 401, body: failure('UNAUTHORIZED', 'expired') }];

    await expect(apiGet('/api/v1/products')).rejects.toBeInstanceOf(ApiError);

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    // One attempt only — a failed refresh must not spin.
    expect(requests).toHaveLength(1);
  });

  it('never refreshes on a login 401 — that means wrong password', async () => {
    setAuthTokenProvider(() => 'whatever');
    const refresher = jest.fn(async () => true);
    setTokenRefresher(refresher);

    replies = [{ status: 401, body: failure('UNAUTHORIZED', 'Incorrect email or password.') }];

    await expect(apiClient.post('/api/v1/auth/login', {})).rejects.toBeInstanceOf(ApiError);

    expect(refresher).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
  });

  it('does not refresh a second time for the replayed request', async () => {
    setAuthTokenProvider(() => 'expired');
    const refresher = jest.fn(async () => true);
    setTokenRefresher(refresher);

    replies = [
      { status: 401, body: failure('UNAUTHORIZED', 'expired') },
      { status: 401, body: failure('UNAUTHORIZED', 'still expired') },
    ];

    await expect(apiGet('/api/v1/products')).rejects.toBeInstanceOf(ApiError);

    expect(refresher).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(2);
  });
});
