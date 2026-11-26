import {
  formatUsername,
  parseUsernameNumber,
  usernameSequencePurpose,
} from './company-users.service';
import { CompanyRole } from './enums/company-role.enum';

describe('generated usernames', () => {
  it.each([
    [CompanyRole.ADMIN, 1, 'admin01'],
    [CompanyRole.MANAGER, 2, 'manager02'],
    [CompanyRole.STAFF, 12, 'staff12'],
    [CompanyRole.STAFF, 100, 'staff100'],
  ])('formats %s #%d as %s', (role, n, expected) => {
    expect(formatUsername(role, n)).toBe(expected);
  });

  it('parses a generated username back to its number', () => {
    expect(parseUsernameNumber(CompanyRole.ADMIN, 'admin01')).toBe(1);
    expect(parseUsernameNumber(CompanyRole.STAFF, 'staff100')).toBe(100);
  });

  it('returns null for a username of another role or shape', () => {
    expect(parseUsernameNumber(CompanyRole.ADMIN, 'staff01')).toBeNull();
    expect(parseUsernameNumber(CompanyRole.ADMIN, 'admin')).toBeNull();
    expect(parseUsernameNumber(CompanyRole.ADMIN, 'admin0x')).toBeNull();
  });

  it('round-trips', () => {
    for (const role of [CompanyRole.ADMIN, CompanyRole.MANAGER, CompanyRole.STAFF]) {
      for (const n of [1, 9, 10, 99, 250]) {
        expect(parseUsernameNumber(role, formatUsername(role, n))).toBe(n);
      }
    }
  });

  it('keeps one counter per role', () => {
    expect(usernameSequencePurpose(CompanyRole.STAFF)).toBe('username-staff');
    expect(usernameSequencePurpose(CompanyRole.ADMIN)).not.toBe(
      usernameSequencePurpose(CompanyRole.STAFF),
    );
  });
});
