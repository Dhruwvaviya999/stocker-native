/**
 * Client-side form validation (section 23).
 *
 * These rules exist for immediate feedback; the server re-validates everything
 * and stays authoritative. What matters here is that the two agree, so a form
 * the client accepts is not then rejected by the API.
 */

import { loginSchema, passwordSchema, platformLoginSchema } from './schemas';

const VALID_LOGIN = { companyCode: 'STEP', username: 'admin01', password: 'anything' } as const;

/** First message for a field, or undefined when the field validated. */
function issueFor(result: { success: boolean; error?: { issues: readonly unknown[] } }, field: string): string | undefined {
  if (result.success) return undefined;
  const issues = (result.error?.issues ?? []) as { path: (string | number)[]; message: string }[];
  return issues.find((issue) => issue.path[0] === field)?.message;
}

/** First message from a bare schema (no field path). */
function firstIssue(result: { success: boolean; error?: { issues: readonly unknown[] } }): string | undefined {
  if (result.success) return undefined;
  const issues = (result.error?.issues ?? []) as { message: string }[];
  return issues[0]?.message;
}

describe('loginSchema', () => {
  it('accepts a well-formed company sign-in', () => {
    expect(loginSchema.safeParse(VALID_LOGIN).success).toBe(true);
  });

  it('normalises the company code to uppercase and the username to lowercase, like the server', () => {
    const result = loginSchema.safeParse({
      companyCode: '  step ',
      username: ' Admin01 ',
      password: 'anything',
    });

    expect(result.success).toBe(true);
    expect(result.data?.companyCode).toBe('STEP');
    expect(result.data?.username).toBe('admin01');
  });

  it('requires a company code', () => {
    const result = loginSchema.safeParse({ ...VALID_LOGIN, companyCode: '   ' });

    expect(issueFor(result, 'companyCode')).toBe('Company code is required.');
  });

  it('requires a username', () => {
    const result = loginSchema.safeParse({ ...VALID_LOGIN, username: '' });

    expect(issueFor(result, 'username')).toBe('Username is required.');
  });

  it('requires a password', () => {
    const result = loginSchema.safeParse({ ...VALID_LOGIN, password: '' });

    expect(issueFor(result, 'password')).toBe('Password is required.');
  });

  it('does NOT apply the strength policy — an old password must still sign in', () => {
    const result = loginSchema.safeParse({ ...VALID_LOGIN, password: 'short' });

    expect(result.success).toBe(true);
  });

  it('has no email field any more', () => {
    const result = loginSchema.safeParse({ ...VALID_LOGIN, email: 'ada@example.com' });

    expect(result.data).not.toHaveProperty('email');
  });
});

describe('platformLoginSchema', () => {
  it('accepts a username or an email as the identifier', () => {
    expect(platformLoginSchema.safeParse({ identifier: 'root', password: 'x' }).success).toBe(true);
    expect(
      platformLoginSchema.safeParse({ identifier: 'ops@example.com', password: 'x' }).success,
    ).toBe(true);
  });

  it('requires an identifier', () => {
    const result = platformLoginSchema.safeParse({ identifier: ' ', password: 'x' });

    expect(issueFor(result, 'identifier')).toBe('Username or email is required.');
  });
});

describe('passwordSchema (used when a password is set)', () => {
  const VARIETY_MESSAGE =
    'Use 16 characters or more, or include an uppercase letter, a lowercase letter and a number.';

  it('accepts a well-formed password', () => {
    expect(passwordSchema.safeParse('Password123').success).toBe(true);
  });

  it.each([
    ['too short', 'Pass1', 'Password must be at least 8 characters.'],
    // All three are under sixteen characters, so composition still applies.
    ['short and has no uppercase', 'password123', VARIETY_MESSAGE],
    ['short and has no digit', 'PasswordAbc', VARIETY_MESSAGE],
    ['short and has no lowercase', 'PASSWORD123', VARIETY_MESSAGE],
  ])('rejects a password that is %s', (_label, password, message) => {
    expect(firstIssue(passwordSchema.safeParse(password))).toBe(message);
  });

  it('accepts a long passphrase with no capital and no digit', () => {
    expect(passwordSchema.safeParse('correct horse battery staple').success).toBe(true);
  });

  it('rejects a password longer than bcrypt can store', () => {
    // Past 72 bytes bcrypt discards the rest, so accepting it would accept a
    // password the server does not actually keep.
    expect(firstIssue(passwordSchema.safeParse('a'.repeat(73)))).toBe(
      'Password must be at most 72 bytes so none of it is discarded.',
    );
  });

  it('counts BYTES, not characters, against the bcrypt limit', () => {
    // Each of these is three UTF-8 bytes, so 25 characters is 75 bytes.
    expect(passwordSchema.safeParse('あ'.repeat(25)).success).toBe(false);
  });
});
