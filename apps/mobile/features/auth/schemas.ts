/**
 * Form validation for the sign-in and sign-up screens.
 *
 * These rules exist to give immediate, readable feedback — the server remains
 * the authority on every one of them and re-validates each request. Nothing
 * here is a security control; it is UX only.
 */

import { emailSchema, requiredString, z } from '@/lib/validation';

const NAME_MAX_LENGTH = 120;

const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;

/**
 * Mirrors the server policy: at least one lowercase letter, one uppercase
 * letter and one digit. Written as a single lookahead-based test so the user
 * reads one sentence instead of three stacked failures.
 */
const PASSWORD_COMPOSITION = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/;

/** Never trimmed — leading and trailing spaces are legitimate password characters. */
const passwordSchema = z
  .string({ error: 'Password is required.' })
  .min(PASSWORD_MIN_LENGTH, {
    error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`,
  })
  .max(PASSWORD_MAX_LENGTH, {
    error: `Password must be ${PASSWORD_MAX_LENGTH} characters or fewer.`,
  })
  .regex(PASSWORD_COMPOSITION, {
    error: 'Password must include an uppercase letter, a lowercase letter and a number.',
  });

/**
 * Sign-in deliberately does not apply the strength policy: an account created
 * before a policy change must still be able to sign in, and rejecting a
 * password locally would only tell an attacker what the policy is.
 */
export const loginSchema = z.object({
  email: emailSchema,
  password: z.string({ error: 'Password is required.' }).min(1, { error: 'Password is required.' }),
});

export const registerSchema = z
  .object({
    name: requiredString('Name', NAME_MAX_LENGTH),
    email: emailSchema,
    password: passwordSchema,
    confirmPassword: z
      .string({ error: 'Please confirm your password.' })
      .min(1, { error: 'Please confirm your password.' }),
  })
  .refine((values) => values.confirmPassword === values.password, {
    error: 'Passwords do not match.',
    // Attach the issue to the field the user has to fix, so it renders under
    // the confirmation input rather than at the form root.
    path: ['confirmPassword'],
  });

export type LoginValues = z.infer<typeof loginSchema>;
export type RegisterValues = z.infer<typeof registerSchema>;
