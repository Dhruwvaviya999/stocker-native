import { z } from 'zod';

import { companyMembershipSchema } from '@/features/companies/types';

/**
 * Wire shapes for `/api/v1/auth/*`, as they arrive after the response envelope
 * has been unwrapped.
 *
 * Schema first, type second: the network is the one boundary where TypeScript's
 * guarantees stop, so every payload is parsed rather than asserted — a role the
 * app has never heard of must fail loudly here, not silently unlock a screen.
 */

/**
 * PLATFORM authority. Phase 3 split Phase 2's single `role` in two: this
 * answers "what are you on the platform?", while company authority lives on
 * each membership (see `companyRoleSchema`).
 */
export const globalRoleSchema = z.enum(['SUPER_ADMIN', 'MEMBER']);

export const authUserSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  // Validated as a plain string, not as an email: this is a server-controlled
  // value being read, not user input being checked.
  email: z.string(),
  globalRole: globalRoleSchema,
  isActive: z.boolean(),
});

export const authResponseSchema = z.object({
  user: authUserSchema,
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  /** Access-token lifetime in SECONDS. */
  expiresIn: z.number().int().positive(),
});

/**
 * `/auth/me` — who the caller is, which companies they may enter, and what they
 * may do in the one currently in context.
 *
 * `permissions` is parsed as plain strings rather than a closed enum on purpose.
 * The server owns that vocabulary and future phases will add to it; narrowing
 * here would make an older build reject a newer server over a permission it was
 * only going to ignore.
 */
export const currentUserSchema = z.object({
  user: authUserSchema,
  companies: z.array(companyMembershipSchema),
  activeCompany: companyMembershipSchema.nullable(),
  permissions: z.array(z.string()),
});

export type GlobalRole = z.infer<typeof globalRoleSchema>;
export type AuthUser = z.infer<typeof authUserSchema>;
export type AuthResponse = z.infer<typeof authResponseSchema>;
export type CurrentUser = z.infer<typeof currentUserSchema>;
