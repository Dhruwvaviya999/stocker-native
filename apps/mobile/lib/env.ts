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

function readEnv(): Env {
  // These must stay literal static property accesses — see the file header.
  const rawApiUrl = process.env.EXPO_PUBLIC_API_URL?.trim();
  const rawApiTimeout = process.env.EXPO_PUBLIC_API_TIMEOUT?.trim();

  // A variable declared but left empty (`EXPO_PUBLIC_API_URL=`, which is what
  // `.env.example` ships) is inlined by Expo as `''`, never `undefined`. "Unset"
  // and "set to nothing" must therefore resolve identically — using `??` here
  // would warn about falling back and then not fall back, crashing at import.
  const apiUrl = rawApiUrl ? rawApiUrl : DEV_API_URL;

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
