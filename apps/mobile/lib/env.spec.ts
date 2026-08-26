/**
 * Release build configuration (sections 75, 82 and 83).
 *
 * `readEnv` itself runs once at import with `__DEV__` true, so the branch that
 * matters in a shipped app cannot be exercised by calling it. The predicate it
 * branches on is exported and tested here instead — which is the part with the
 * rules in it.
 */

import { env, isCleartextToPublicHost } from './env';

describe('cleartext API origins', () => {
  it('refuses http to a routable host', () => {
    // A shipped app talking plain HTTP across the internet is bearer tokens in
    // the clear. This is the case the check exists for.
    for (const url of [
      'http://api.example.com',
      'http://api.example.com:8080',
      'http://203.0.113.10',
      'HTTP://API.EXAMPLE.COM',
    ]) {
      expect(isCleartextToPublicHost(url)).toBe(true);
    }
  });

  it('allows http to loopback and the private ranges', () => {
    // `expo export` bundles with `__DEV__` false even for a local build, and a
    // LAN address never leaves the building. Refusing these would break the
    // ordinary physical-device workflow for no benefit.
    for (const url of [
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'http://10.0.2.2:3000',
      'http://192.168.1.42:3000',
      'http://172.16.0.5:3000',
      'http://172.31.255.254:3000',
    ]) {
      expect(isCleartextToPublicHost(url)).toBe(false);
    }
  });

  it('does not mistake a near-miss for a private range', () => {
    // 172.15 and 172.32 are outside 172.16.0.0/12, and 100.x is not private.
    for (const url of ['http://172.15.0.1', 'http://172.32.0.1', 'http://100.64.0.1']) {
      expect(isCleartextToPublicHost(url)).toBe(true);
    }
  });

  it('never objects to https, wherever it points', () => {
    for (const url of ['https://api.example.com', 'https://localhost:3000']) {
      expect(isCleartextToPublicHost(url)).toBe(false);
    }
  });
});

describe('the resolved environment', () => {
  it('exposes an absolute origin with no trailing slash', () => {
    expect(env.apiUrl).toMatch(/^https?:\/\//);
    expect(env.apiUrl.endsWith('/')).toBe(false);
  });

  it('carries no secret-looking configuration', () => {
    // Everything in `EXPO_PUBLIC_*` ships inside the bundle and is readable by
    // anyone with the app. Only an origin and a timeout belong here.
    expect(Object.keys(env).sort()).toEqual(['apiTimeoutMs', 'apiUrl', 'isDev']);
  });

  it('keeps the request timeout bounded', () => {
    expect(env.apiTimeoutMs).toBeGreaterThan(0);
    expect(env.apiTimeoutMs).toBeLessThanOrEqual(60_000);
  });
});
