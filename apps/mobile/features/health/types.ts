import { z } from 'zod';

/**
 * The shape the server returns as the envelope's `data`.
 *
 * This is a schema first and a type second: the network is the one boundary
 * where TypeScript's guarantees stop, so the payload is parsed rather than
 * asserted. Every future feature slice follows the same pattern.
 */
export const databaseHealthSchema = z.object({
  status: z.enum(['connected', 'disconnected']),
  name: z.string().optional(),
});

export const healthSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  message: z.string(),
  uptime: z.number(),
  environment: z.string(),
  version: z.string(),
  database: databaseHealthSchema,
});

export type DatabaseHealth = z.infer<typeof databaseHealthSchema>;
export type HealthStatus = z.infer<typeof healthSchema>;
