/**
 * Client-side form validation (section 23).
 *
 * These rules exist for immediate feedback; the server re-validates everything
 * and stays authoritative. What matters here is that the two agree, so a form
 * the client accepts is not then rejected by the API.
 */

import { loginSchema, registerSchema } from './schemas';

const VALID_REGISTRATION = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  password: 'Password123',
  confirmPassword: 'Password123',
} as const;

/** First message for a field, or undefined when the field validated. */
function issueFor(result: { success: boolean; error?: { issues: readonly unknown[] } }, field: string): string | undefined {
  if (result.success) return undefined;
  const issues = (result.error?.issues ?? []) as { path: (string | number)[]; message: string }[];
  return issues.find((issue) => issue.path[0] === field)?.message;
}

describe('loginSchema', () => {
  it('accepts a well-formed sign-in', () => {
    const result = loginSchema.safeParse({ email: 'ada@example.com', password: 'anything' });

    expect(result.success).toBe(true);
  });

  it('normalises the email the way the server does', () => {
    const result = loginSchema.safeParse({ email: '  Ada@Example.COM ', password: 'anything' });

    expect(result.success).toBe(true);
    expect(result.data?.email).toBe('ada@example.com');
  });

  it('rejects a malformed email', () => {
    const result = loginSchema.safeParse({ email: 'not-an-email', password: 'anything' });

    expect(issueFor(result, 'email')).toBe('Enter a valid email address.');
  });

  it('requires a password', () => {
    const result = loginSchema.safeParse({ email: 'ada@example.com', password: '' });

    expect(issueFor(result, 'password')).toBe('Password is required.');
  });

  it('does NOT apply the strength policy — an old password must still sign in', () => {
    const result = loginSchema.safeParse({ email: 'ada@example.com', password: 'short' });

    expect(result.success).toBe(true);
  });
});

describe('registerSchema', () => {
  it('accepts a well-formed registration', () => {
    expect(registerSchema.safeParse(VALID_REGISTRATION).success).toBe(true);
  });

  it('requires a name', () => {
    const result = registerSchema.safeParse({ ...VALID_REGISTRATION, name: '   ' });

    expect(issueFor(result, 'name')).toBe('Name is required.');
  });

  const VARIETY_MESSAGE =
    'Use 16 characters or more, or include an uppercase letter, a lowercase letter and a number.';

  it.each([
    ['too short', 'Pass1', 'Password must be at least 8 characters.'],
    // All three are under sixteen characters, so composition still applies.
    ['short and has no uppercase', 'password123', VARIETY_MESSAGE],
    ['short and has no digit', 'PasswordAbc', VARIETY_MESSAGE],
    ['short and has no lowercase', 'PASSWORD123', VARIETY_MESSAGE],
  ])('rejects a password that is %s', (_label, password, message) => {
    const result = registerSchema.safeParse({
      ...VALID_REGISTRATION,
      password,
      confirmPassword: password,
    });

    expect(issueFor(result, 'password')).toBe(message);
  });

  it('accepts a long passphrase with no capital and no digit', () => {
    // The rule this phase changed. The old policy rejected this and accepted
    // `Passw0rd`, which is the wrong way round by a wide margin.
    const password = 'correct horse battery staple';
    const result = registerSchema.safeParse({
      ...VALID_REGISTRATION,
      password,
      confirmPassword: password,
    });

    expect(result.success).toBe(true);
  });

  it('rejects a password longer than bcrypt can store', () => {
    // Past 72 bytes bcrypt discards the rest, so accepting it would accept a
    // password the server does not actually keep.
    const password = 'a'.repeat(73);
    const result = registerSchema.safeParse({
      ...VALID_REGISTRATION,
      password,
      confirmPassword: password,
    });

    expect(issueFor(result, 'password')).toBe(
      'Password must be at most 72 bytes so none of it is discarded.',
    );
  });

  it('counts BYTES, not characters, against the bcrypt limit', () => {
    // Each of these is three UTF-8 bytes, so 25 characters is 75 bytes — over
    // the limit while looking comfortably short.
    const password = 'あ'.repeat(25);
    const result = registerSchema.safeParse({
      ...VALID_REGISTRATION,
      password,
      confirmPassword: password,
    });

    expect(result.success).toBe(false);
  });

  it('reports a mismatch on the confirmation field, where the user must fix it', () => {
    const result = registerSchema.safeParse({
      ...VALID_REGISTRATION,
      confirmPassword: 'Password124',
    });

    expect(issueFor(result, 'confirmPassword')).toBe('Passwords do not match.');
  });

  it('has no `role` field, so the form cannot ask for one', () => {
    const result = registerSchema.safeParse({ ...VALID_REGISTRATION, role: 'SUPER_ADMIN' });

    expect(result.success).toBe(true);
    expect(result.data).not.toHaveProperty('role');
  });
});
