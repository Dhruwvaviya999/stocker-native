import { registerDecorator, type ValidationArguments, type ValidationOptions } from 'class-validator';

/**
 * The password policy, and the two problems it fixes.
 *
 * ---------------------------------------------------------------------------
 * 1. bcrypt SILENTLY TRUNCATES AT 72 BYTES.
 *
 * The previous rule allowed 128 characters. bcrypt — every implementation of
 * it, including bcryptjs — ignores everything past the 72nd byte. So two
 * passwords sharing their first 72 bytes were the same password as far as the
 * hash was concerned, and a user who carefully chose a 100-character phrase got
 * 72 bytes of it with no indication that the rest was discarded.
 *
 * That is exactly the "no silent truncation" case: the limit is now 72 BYTES,
 * checked in bytes rather than characters because a passphrase with accented
 * letters or emoji reaches the limit sooner than its length suggests, and
 * rejected with a message that says so.
 *
 * ---------------------------------------------------------------------------
 * 2. COMPOSITION RULES REJECTED THE STRONGEST PASSWORDS.
 *
 * The previous rule required a lowercase letter, an uppercase letter and a
 * digit, at a minimum of 8 characters. That accepts `Passw0rd` — which is in
 * every wordlist — and rejects `correct horse battery staple`, which is
 * enormously stronger. NIST SP 800-63B has recommended against composition
 * rules for years for precisely this reason: they push people towards
 * predictable substitutions and away from length.
 *
 * The rule here is length-first: a genuinely long password needs nothing else,
 * and a short one still has to have some variety. Nobody is forced to use a
 * passphrase, and nobody is prevented from using one.
 * ---------------------------------------------------------------------------
 */

/** Below this, composition is still required. */
export const MIN_PASSWORD_LENGTH = 8;

/**
 * At or above this, length alone is enough.
 *
 * Sixteen characters of ordinary words carries far more entropy than eight
 * characters of forced variety, and it is a length people will actually choose
 * when the alternative is remembering where they put the digit.
 */
export const PASSPHRASE_LENGTH = 16;

/**
 * bcrypt's hard limit. NOT a policy choice — anything past this byte is
 * discarded by the algorithm, so accepting it would be accepting a password the
 * system does not actually store.
 */
export const MAX_PASSWORD_BYTES = 72;

/** At least one lowercase letter, one uppercase letter and one digit. */
const COMPOSITION = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/;

export type PasswordProblem =
  | 'not-a-string'
  | 'too-short'
  | 'too-many-bytes'
  | 'needs-variety'
  | null;

/**
 * Returns the FIRST problem with a password, or `null` when it is acceptable.
 *
 * Exported separately from the decorator so the policy can be unit-tested as a
 * pure function, which is the only way to assert every branch without building
 * a validation context.
 */
export function checkPassword(value: unknown): PasswordProblem {
  if (typeof value !== 'string') return 'not-a-string';

  if (value.length < MIN_PASSWORD_LENGTH) return 'too-short';

  // Bytes, not characters. `Buffer.byteLength` is what bcrypt will see.
  if (Buffer.byteLength(value, 'utf8') > MAX_PASSWORD_BYTES) return 'too-many-bytes';

  if (value.length >= PASSPHRASE_LENGTH) return null;

  return COMPOSITION.test(value) ? null : 'needs-variety';
}

/**
 * The messages.
 *
 * Each one says what to do rather than what went wrong, and `needs-variety`
 * names the alternative — a user told only "add a capital and a number" will
 * add a capital and a number, when what actually helps them is length.
 */
const MESSAGES: Record<Exclude<PasswordProblem, null>, string> = {
  'not-a-string': 'Password must be text.',
  'too-short': `Password must be at least ${String(MIN_PASSWORD_LENGTH)} characters.`,
  'too-many-bytes': `Password must be at most ${String(MAX_PASSWORD_BYTES)} bytes — the limit of the hashing algorithm. Choose a shorter one so none of it is discarded.`,
  'needs-variety': `A password shorter than ${String(PASSPHRASE_LENGTH)} characters must contain a lowercase letter, an uppercase letter and a number. A longer passphrase needs none of those.`,
};

export function describePasswordProblem(problem: Exclude<PasswordProblem, null>): string {
  return MESSAGES[problem];
}

/** `@IsUsablePassword()` — the single decorator a password field needs. */
export function IsUsablePassword(options?: ValidationOptions): PropertyDecorator {
  return function apply(target: object, propertyName: string | symbol): void {
    registerDecorator({
      name: 'isUsablePassword',
      target: target.constructor,
      propertyName: propertyName as string,
      ...(options === undefined ? {} : { options }),
      validator: {
        validate(value: unknown): boolean {
          return checkPassword(value) === null;
        },
        defaultMessage(args: ValidationArguments): string {
          const problem = checkPassword(args.value);
          return problem === null ? '' : describePasswordProblem(problem);
        },
      },
    });
  };
}
