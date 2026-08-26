/**
 * Typed, validated runtime configuration.
 *
 * Expo inlines `process.env.EXPO_PUBLIC_*` at build time by doing a *textual*
 * substitution on the source. That only works for a literal, static property
 * access — `process.env[key]` or destructuring would leave the value undefined
 * in a release build. Every read below is therefore written out in full.
 */

import { Platform } from 'react-native';
import { z } from 'zod';

/**
 * Development fallback host.
 *
 * The Android emulator runs behind its own NAT: `localhost` inside the emulator
 * is the emulator itself, not the developer's machine. `10.0.2.2` is the alias
 * the emulator maps back to the host loopback. This one line is the most common
 * cause of "my app can't reach my API" — on a *physical* device neither value
 * works and you must set `EXPO_PUBLIC_API_URL` to the machine's LAN IP
 * (e.g. `http://192.168.1.20:3000`).
 */
const DEV_API_URL = Platform.OS === 'android' ? 'http://10.0.2.2:3000' : 'http://localhost:3000';

const DEFAULT_API_TIMEOUT_MS = 15_000;

/** Maps a schema field back to the env var a developer has to fix. */
const ENV_VAR_BY_FIELD = {
  apiUrl: 'EXPO_PUBLIC_API_URL',
  apiTimeoutMs: 'EXPO_PUBLIC_API_TIMEOUT',
} as const;

const envSchema = z.object({
  apiUrl: z
    .url({ error: 'must be an absolute URL, e.g. https://api.example.com' })
    // `z.url()` alone accepts a scheme-less `host:3000`, which is the exact slip
    // this variable is most often misconfigured with, and it would surface much
    // later as an opaque "no connection" error.
    .refine((value) => /^https?:\/\//i.test(value), {
      error: 'must start with http:// or https://',
    })
    // Trailing slashes double up against Axios `baseURL` + a leading-slash path.
    .transform((value) => value.replace(/\/+$/, '')),
  apiTimeoutMs: z.coerce
    .number({ error: 'must be a number of milliseconds' })
    .int({ error: 'must be a whole number of milliseconds' })
    .positive({ error: 'must be greater than zero' })
    // Non-essential: a nonsense value degrades to the default instead of
    // taking the app down, which is what `.env.example` promises.
    .catch(DEFAULT_API_TIMEOUT_MS),
});

export interface Env {
  /** API origin with any trailing slash removed. */
  readonly apiUrl: string;
  /** Request timeout in milliseconds. */
  readonly apiTimeoutMs: number;
  /** True in a development build (`__DEV__`). */
  readonly isDev: boolean;
}

/**
 * Whether an `http://` origin is one a release build may legitimately use.
 *
 * The rule is PUBLIC vs PRIVATE, not local vs remote, and the distinction
 * matters in both directions:
 *
 *   allowed   loopback and the RFC 1918 private ranges. `expo export` bundles
 *             with `__DEV__` false even when a developer is producing a local
 *             build to point at their own machine, and a LAN address never
 *             leaves the building — refusing it would break the ordinary
 *             physical-device workflow for no security benefit.
 *
 *   refused   anything routable. `http://api.example.com` in a shipped app is
 *             bearer tokens crossing the internet in the clear. Both platforms
 *             block it by default (iOS ATS, Android cleartext policy), but
 *             relying on the platform means the failure surfaces on a device as
 *             an unexplained network error rather than here, at build time.
 */
function hostOf(url: string): string {
  return url.replace(/^https?:\/\//i, '').split('/')[0]?.split(':')[0]?.toLowerCase() ?? '';
}

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];

/** 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 — including the emulator alias 10.0.2.2. */
const PRIVATE_RANGE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

function isPrivateHost(host: string): boolean {
  return LOOPBACK_HOSTS.includes(host) || PRIVATE_RANGE.test(host);
}

export function isCleartextToPublicHost(url: string): boolean {
  if (!/^http:\/\//i.test(url)) return false;
  return !isPrivateHost(hostOf(url));
}

function readEnv(): Env {
  // These must stay literal static property accesses — see the file header.
  const rawApiUrl = process.env.EXPO_PUBLIC_API_URL?.trim();
  const rawApiTimeout = process.env.EXPO_PUBLIC_API_TIMEOUT?.trim();

  /*
   * THE DEVELOPMENT FALLBACK IS DEVELOPMENT-ONLY.
   *
   * `DEV_API_URL` is a localhost address. Applied in a release build — which is
   * what happened before this check — an app shipped without
   * `EXPO_PUBLIC_API_URL` would point at the phone's own loopback and fail
   * every request with a connection error that looks like the user's network.
   *
   * A missing origin is a build-configuration mistake, and the right moment to
   * find out is at build time, not from a support ticket.
   */
  if (!rawApiUrl && !__DEV__) {
    throw new Error(
      'EXPO_PUBLIC_API_URL is not set. A release build has no development ' +
        'fallback — set it in the build environment and rebuild.',
    );
  }

  // A variable declared but left empty (`EXPO_PUBLIC_API_URL=`, which is what
  // `.env.example` ships) is inlined by Expo as `''`, never `undefined`. "Unset"
  // and "set to nothing" must therefore resolve identically — using `??` here
  // would warn about falling back and then not fall back, crashing at import.
  const apiUrl = rawApiUrl ? rawApiUrl : DEV_API_URL;

  if (!__DEV__ && isCleartextToPublicHost(apiUrl)) {
    throw new Error(
      'EXPO_PUBLIC_API_URL uses http:// to a public host. A release build must ' +
        'use https:// — access tokens would otherwise cross the internet in the ' +
        'clear. (Loopback and private LAN addresses are allowed.)',
    );
  }

  // The timeout is non-essential, so an unusable value degrades to the default
  // rather than taking the whole app down. `.env.example` documents it this way.
  const apiTimeoutMs = rawApiTimeout ? rawApiTimeout : DEFAULT_API_TIMEOUT_MS;

  if (!rawApiUrl && __DEV__) {
    console.warn(
      `[env] EXPO_PUBLIC_API_URL is not set — falling back to ${DEV_API_URL}. ` +
        'Create apps/mobile/.env with EXPO_PUBLIC_API_URL=<your api origin>. ' +
        'On a physical device use your machine LAN IP, not localhost.',
    );
  }

  const parsed = envSchema.safeParse({ apiUrl, apiTimeoutMs });

  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => {
      const field = issue.path[0];
      const name =
        typeof field === 'string' && field in ENV_VAR_BY_FIELD
          ? ENV_VAR_BY_FIELD[field as keyof typeof ENV_VAR_BY_FIELD]
          : String(field ?? 'env');
      return `  - ${name}: ${issue.message}`;
    });

    throw new Error(
      `Invalid environment configuration. Check apps/mobile/.env and restart the bundler ` +
        `with a cleared cache (\`npx expo start -c\`):\n${problems.join('\n')}`,
    );
  }

  return Object.freeze({
    apiUrl: parsed.data.apiUrl,
    apiTimeoutMs: parsed.data.apiTimeoutMs,
    isDev: __DEV__,
  });
}

export const env: Env = readEnv();
