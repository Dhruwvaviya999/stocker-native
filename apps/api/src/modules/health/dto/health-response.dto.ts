/**
 * Response contract for `GET /health`.
 *
 * Type-only on purpose: this is an outbound shape, so it carries no
 * class-validator decorators. The mobile client mirrors these declarations
 * verbatim, which is why every member is documented and none are optional
 * except `database.name`.
 */

/** Overall service health. `degraded` means the API is up but a dependency is not. */
export type HealthStatus = 'ok' | 'degraded';

/** Liveness of the MongoDB connection behind the API. */
export type DatabaseConnectionStatus = 'connected' | 'disconnected';

export interface DatabaseHealth {
  status: DatabaseConnectionStatus;
  /** Database name; absent until the connection has actually been established. */
  name?: string;
}

export interface HealthResponseDto {
  status: HealthStatus;
  /** Fixed human-readable banner, useful when probing the API by hand. */
  message: string;
  /** Process uptime in whole seconds. */
  uptime: number;
  /** Deployment environment, e.g. `development` | `production`. */
  environment: string;
  /** API version string. */
  version: string;
  database: DatabaseHealth;
}
