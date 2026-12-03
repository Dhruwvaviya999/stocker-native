/**
 * Form validation for the sign-in screens, plus the password policy reused
 * wherever a password is SET (creating a user, resetting one).
 *
 * These rules exist to give immediate, readable feedback — the server remains
 * the authority on every one of them and re-validates each request. Nothing
 * here is a security control; it is UX only.
 */

import { requiredString, z } from '@/lib/validation';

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
 *
 * Exported because company administrators set passwords for their users (on
 * creation and on reset), and the platform admin sets the first admin's.
 */
export const passwordSchema = z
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

const COMPANY_CODE_MAX_LENGTH = 12;
const USERNAME_MAX_LENGTH = 64;
const IDENTIFIER_MAX_LENGTH = 254;

/** Presence only on sign-in — see `loginSchema`. */
const signInPasswordSchema = z
  .string({ error: 'Password is required.' })
  .min(1, { error: 'Password is required.' });

/**
 * Company sign-in: company code + username + password.
 *
 * The code is normalised to uppercase and the username to lowercase here, the
 * same rule the server applies, so `step` / `Admin01` sign in as `STEP` /
 * `admin01`.
 *
 * Sign-in deliberately does not apply the strength policy: an account created
 * before a policy change must still be able to sign in, and rejecting a
 * password locally would only tell an attacker what the policy is.
 */
export const loginSchema = z.object({
  companyCode: requiredString('Company code', COMPANY_CODE_MAX_LENGTH).toUpperCase(),
  username: requiredString('Username', USERNAME_MAX_LENGTH).toLowerCase(),
  password: signInPasswordSchema,
});

/**
 * Platform (SUPER_ADMIN) sign-in. The identifier is a username or an email;
 * the server decides which, so it is only trimmed here.
 */
export const platformLoginSchema = z.object({
  identifier: requiredString('Username or email', IDENTIFIER_MAX_LENGTH),
  password: signInPasswordSchema,
});

export type LoginValues = z.infer<typeof loginSchema>;
export type PlatformLoginValues = z.infer<typeof platformLoginSchema>;
