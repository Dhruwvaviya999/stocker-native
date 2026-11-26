import { codeBaseFrom } from './migrate-company-identity';

describe('migrate-company-identity: codeBaseFrom', () => {
  it.each([
    ['step-enterprise', 'STEPENTERPRI'],
    ['stocker-dev', 'STOCKERDEV'],
    ['acme', 'ACME'],
    ['9-lives', 'C9LIVES'],
    ['a', 'AX'],
    ['', 'CX'],
    ['Ünïcode Shoes', 'NCODESHOES'],
  ])('%p -> %p', (source, expected) => {
    expect(codeBaseFrom(source)).toBe(expected);
  });

  it('always produces a valid company code', () => {
    for (const source of ['x', '---', '123', 'a very long company name indeed', 'Ω']) {
      expect(codeBaseFrom(source)).toMatch(/^[A-Z][A-Z0-9]{1,11}$/);
    }
  });
});
