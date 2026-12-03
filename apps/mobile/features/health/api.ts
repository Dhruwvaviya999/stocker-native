import { apiGet, type RequestOptions } from '@/lib/api';

import { healthSchema, type HealthStatus } from './types';

/**
 * `/health` is mounted on the server root, not under the `/api/v1` prefix, and
 * `env.apiUrl` is the origin — so the path is requested exactly as written.
 * `apiGet` has already unwrapped the response envelope, so what arrives here is
 * the `data` payload; `parse` is what turns it from `unknown` into a real type.
 */
export async function fetchHealth(options?: RequestOptions): Promise<HealthStatus> {
  const payload: unknown = await apiGet('/health', options);
  return healthSchema.parse(payload);
}
