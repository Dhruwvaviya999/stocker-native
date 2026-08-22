import { z } from 'zod';

/**
 * Wire shapes for `/api/v1/auth/*`, as they arrive after the response envelope
 * has been unwrapped.
 *
 * Schema first, type second: the network is the one boundary where TypeScript's
 * guarantees stop, so every payload is parsed rather than asserted — a role the
 * app has never heard of must fail loudly here, not silently unlock a screen.
 */

export const userRoleSchema = z.enum(['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'STAFF']);

export const authUserSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  // Validated as a plain string, not as an email: this is a server-controlled
  // value being read, not user input being checked.
  email: z.string(),
  role: userRoleSchema,
  isActive: z.boolean(),
});

export const authResponseSchema = z.object({
  user: authUserSchema,
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  /** Access-token lifetime in SECONDS. */
  expiresIn: z.number().int().positive(),
});

export type UserRole = z.infer<typeof userRoleSchema>;
export type AuthUser = z.infer<typeof authUserSchema>;
export type AuthResponse = z.infer<typeof authResponseSchema>;
