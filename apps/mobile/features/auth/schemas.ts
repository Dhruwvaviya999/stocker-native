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

/** At or above this, length alone is enough. Mirrors the server policy. */
const PASSPHRASE_LENGTH = 16;

/**
 * bcrypt's hard limit, counted in BYTES.
 *
 * Not a policy choice and not a round number: bcrypt discards everything past
 * the 72nd byte, so a longer password is one the server cannot actually store.
 * The old rule allowed 128 CHARACTERS, which silently threw part of a careful
 * passphrase away — and an accented or emoji character costs several bytes, so
 * the character count is not a safe proxy.
 */
const PASSWORD_MAX_BYTES = 72;

/** At least one lowercase letter, one uppercase letter and one digit. */
const PASSWORD_COMPOSITION = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/;

/**
 * UTF-8 byte length, without `Buffer` — which React Native does not provide.
 *
 * `TextEncoder` is available in Hermes and on web, and gives exactly the count
 * the server's `Buffer.byteLength` produces.
 */
function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * Never trimmed — leading and trailing spaces are legitimate password characters.
 *
 * LENGTH FIRST, mirroring `apps/api/.../password-policy.ts`: sixteen characters
 * of ordinary words beats eight characters of forced variety, and the old rule
 * rejected the former while accepting `Passw0rd`.
 */
const passwordSchema = z
  .string({ error: 'Password is required.' })
  .min(PASSWORD_MIN_LENGTH, {
    error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`,
  })
  .refine((value) => utf8Bytes(value) <= PASSWORD_MAX_BYTES, {
    error: `Password must be at most ${PASSWORD_MAX_BYTES} bytes so none of it is discarded.`,
  })
  .refine((value) => value.length >= PASSPHRASE_LENGTH || PASSWORD_COMPOSITION.test(value), {
    error: `Use ${PASSPHRASE_LENGTH} characters or more, or include an uppercase letter, a lowercase letter and a number.`,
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
