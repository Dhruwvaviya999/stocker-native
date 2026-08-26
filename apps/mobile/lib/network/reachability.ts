/**
 * "Can we reach OUR API?", asked as cheaply as possible.
 *
 * The device's own connectivity report answers a different question — whether a
 * packet can leave the phone — and the gap between the two is where captive
 * portals, DNS failures, VPN splits and a redeploying server all live.
 *
 * `GET /health` is the right probe because it is the one route that is public,
 * unversioned, and does no database work: it costs the server nothing and needs
 * no credentials, so probing while signed out (or while the session is exactly
 * what is broken) is safe.
 */

import axios, { type AxiosInstance } from 'axios';

import { env } from '@/lib/env';

/**
 * Short on purpose, and much shorter than the app-wide request timeout.
 *
 * This is a liveness question, not a data request. Waiting fifteen seconds to
 * find out whether the server is up would make the "reconnecting" state useless
 * — by the time it resolved the user would have put the phone down.
 */
export const PROBE_TIMEOUT_MS = 5_000;

/**
 * Its own axios instance, NOT `apiClient`.
 *
 * The shared client refreshes tokens, signs out on 401, unwraps envelopes and
 * reports failures back to the network monitor. Running a probe through it
 * would mean a probe could end a session, and that a failing probe would
 * re-enter the monitor that started it.
 */
const probeClient: AxiosInstance = axios.create({
  baseURL: env.apiUrl,
  timeout: PROBE_TIMEOUT_MS,
  headers: { Accept: 'application/json' },
});

/**
 * Resolves `true` when the API answered — with anything at all.
 *
 * A 500 from `/health` still proves the network path is intact, which is the
 * only thing this function is asked. Whether the server is HEALTHY is a
 * different question, and one the app cannot act on differently.
 */
export async function probeApiReachable(signal?: AbortSignal): Promise<boolean> {
  try {
    await probeClient.get('/health', {
      ...(signal === undefined ? {} : { signal }),
      // Any status is an answer; only a transport failure means unreachable.
      validateStatus: () => true,
    });
    return true;
  } catch {
    return false;
  }
}
