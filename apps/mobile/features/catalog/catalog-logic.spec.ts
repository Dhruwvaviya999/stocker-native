/**
 * Money conversion and form validation (sections 42, 48).
 *
 * The money tests are the ones that matter most here: every price in the app
 * passes through these two functions, and an error in either is a wrong number
 * on a receipt rather than a visual glitch.
 */

import { formatPaise, inputToPaise, paiseToInput } from '@/lib/format';
import { productFormSchema, taxonomySchema, variantFormSchema } from './schemas';
import { countActiveFilters, EMPTY_PRODUCT_FILTERS } from './types';
import { productColors } from './variant-editor';

describe('formatPaise', () => {
  it.each([
    [499900, '₹4,999'],
    [19950, '₹199.50'],
    [0, '₹0'],
    [5, '₹0.05'],
    [50, '₹0.50'],
    [100, '₹1'],
  ])('formats %i paise as %s', (paise, expected) => {
    expect(formatPaise(paise)).toBe(expected);
  });

  it('groups in the Indian system, not thousands', () => {
    // ₹10,00,000 rather than ₹1,000,000 — the grouping a rupee price uses.
    expect(formatPaise(100_000_000)).toBe('₹10,00,000');
  });

  it('drops the decimals only when they are zero', () => {
    expect(formatPaise(400000)).toBe('₹4,000');
    expect(formatPaise(400001)).toBe('₹4,000.01');
  });
});

describe('inputToPaise', () => {
  it.each([
    ['199.50', 19950],
    ['199.5', 19950],
    ['199', 19900],
    ['0', 0],
    ['0.05', 5],
    ['.5', 50],
    ['4,999', 499900],
    ['  120  ', 12000],
  ])('parses %s as %i paise', (input, expected) => {
    expect(inputToPaise(input)).toBe(expected);
  });

  it('avoids the float error that a naive multiply would introduce', () => {
    // `19.99 * 100` is 1998.9999999999998 in IEEE-754. Splitting the string
    // keeps it exact, which is the whole reason this function exists.
    expect(inputToPaise('19.99')).toBe(1999);
    expect(inputToPaise('0.29')).toBe(29);
    expect(inputToPaise('1.10')).toBe(110);
  });

  it.each([
    ['', 'empty'],
    ['   ', 'whitespace'],
    ['abc', 'letters'],
    ['1.234', 'three decimal places'],
    ['-5', 'a negative'],
    ['1e3', 'scientific notation'],
  ])('rejects %s (%s)', (input) => {
    expect(inputToPaise(input)).toBeNull();
  });

  it('returns null rather than zero for blank input', () => {
    // `Number('')` is 0, which would silently make an empty price mean free.
    expect(inputToPaise('')).toBeNull();
    expect(inputToPaise('0')).toBe(0);
  });

  it('rejects an amount above the cap the server enforces', () => {
    expect(inputToPaise('99999999')).toBeNull();
  });
});

describe('paiseToInput', () => {
  it('round-trips through inputToPaise', () => {
    for (const paise of [0, 5, 50, 100, 19950, 499900, 123456]) {
      expect(inputToPaise(paiseToInput(paise))).toBe(paise);
    }
  });

  it('carries no symbol or grouping, so the value can be typed back', () => {
    expect(paiseToInput(499900)).toBe('4999');
    expect(paiseToInput(19950)).toBe('199.50');
  });
});

describe('productFormSchema', () => {
  const VALID = {
    articleNo: 'AIR-1024',
    articleName: 'Nike Air Max',
    description: '',
    categoryId: 'cat-1',
    brandId: 'brand-1',
    unit: 'PAIR' as const,
    images: [],
    purchasePrice: '3000',
    sellingPrice: '4999',
  };

  function messageFor(result: { success: boolean; error?: { issues: readonly unknown[] } }, field: string) {
    if (result.success) return undefined;
    const issues = (result.error?.issues ?? []) as { path: (string | number)[]; message: string }[];
    return issues.find((issue) => issue.path[0] === field)?.message;
  }

  it('accepts a well-formed product', () => {
    expect(productFormSchema.safeParse(VALID).success).toBe(true);
  });

  it('accepts up to 8 photos and refuses a ninth', () => {
    const photo = (n: number) => ({ url: `https://img.test/${String(n)}.jpg` });
    const eight = Array.from({ length: 8 }, (_, n) => photo(n));
    expect(productFormSchema.safeParse({ ...VALID, images: eight }).success).toBe(true);
    expect(productFormSchema.safeParse({ ...VALID, images: [...eight, photo(9)] }).success).toBe(
      false,
    );
  });

  it.each([
    ['articleNo', ''],
    ['articleName', ''],
    ['categoryId', ''],
    ['brandId', ''],
    ['purchasePrice', ''],
    ['sellingPrice', ''],
  ])('requires %s', (field, value) => {
    const result = productFormSchema.safeParse({ ...VALID, [field]: value });
    expect(messageFor(result, field)).toBeDefined();
  });

  it('rejects an article number with a space', () => {
    const result = productFormSchema.safeParse({ ...VALID, articleNo: 'AIR 1024' });
    expect(messageFor(result, 'articleNo')).toBeDefined();
  });

  it('rejects a price that is not a number', () => {
    const result = productFormSchema.safeParse({ ...VALID, sellingPrice: 'free' });
    expect(messageFor(result, 'sellingPrice')).toBeDefined();
  });

  it('warns when the selling price is below the purchase price', () => {
    // A client-side guard, not a server rule — a loss-leader is legitimate, but
    // this is nearly always a typo and the alternative is finding it in a
    // margin report weeks later.
    const result = productFormSchema.safeParse({
      ...VALID,
      purchasePrice: '5000',
      sellingPrice: '4000',
    });
    expect(messageFor(result, 'sellingPrice')).toContain('below the purchase price');
  });

  it('allows an equal purchase and selling price', () => {
    const result = productFormSchema.safeParse({
      ...VALID,
      purchasePrice: '4000',
      sellingPrice: '4000',
    });
    expect(result.success).toBe(true);
  });
});

describe('variantFormSchema', () => {
  const EMPTY = {
    barcode: '',
    size: '9',
    color: 'Black',
    sizeType: 'BIG' as const,
    sellingPrice: '',
    purchasePrice: '',
  };

  it('accepts a variant with only size, colour and size type — the rest is optional', () => {
    expect(variantFormSchema.safeParse(EMPTY).success).toBe(true);
  });

  it('refuses a variant without size or colour', () => {
    expect(variantFormSchema.safeParse({ ...EMPTY, size: '', color: '' }).success).toBe(false);
  });

  it.each([
    ['12345', 'too short'],
    ['890123456789a', 'contains a letter'],
  ])('rejects the barcode %s (%s)', (barcode) => {
    expect(variantFormSchema.safeParse({ ...EMPTY, barcode }).success).toBe(false);
  });

  it('accepts a 13-digit barcode', () => {
    expect(variantFormSchema.safeParse({ ...EMPTY, barcode: '8901234567890' }).success).toBe(true);
  });

  it('accepts a blank price override, meaning inherit', () => {
    expect(variantFormSchema.safeParse({ ...EMPTY, sellingPrice: '' }).success).toBe(true);
  });
});

describe('taxonomySchema', () => {
  it('requires a name', () => {
    expect(taxonomySchema.safeParse({ name: '   ', description: '' }).success).toBe(false);
  });

  it('accepts a name with no description', () => {
    expect(taxonomySchema.safeParse({ name: 'Shoes', description: '' }).success).toBe(true);
  });
});

describe('countActiveFilters', () => {
  it('counts nothing for the empty filters', () => {
    expect(countActiveFilters(EMPTY_PRODUCT_FILTERS)).toBe(0);
  });

  it('ignores search and sort', () => {
    // Search has its own visible field and sort always has a value, so counting
    // them would leave the filter button permanently badged.
    expect(
      countActiveFilters({ ...EMPTY_PRODUCT_FILTERS, search: 'shoe', sort: 'price_asc' }),
    ).toBe(0);
  });

  it('counts each applied filter once', () => {
    expect(
      countActiveFilters({
        ...EMPTY_PRODUCT_FILTERS,
        categoryId: 'c1',
        brandId: 'b1',
        isActive: true,
      }),
    ).toBe(3);
  });

  it('counts a false status filter, which is not the same as unset', () => {
    expect(countActiveFilters({ ...EMPTY_PRODUCT_FILTERS, isActive: false })).toBe(1);
  });
});

describe('productColors', () => {
  it('lists each colour once, in the order the product first used it', () => {
    expect(
      productColors([{ color: 'Black' }, { color: 'Brown' }, { color: 'Black' }, { color: 'Tan' }])
        .options,
    ).toEqual(['Black', 'Brown', 'Tan']);
  });

  it("starts a new variant with the newest variant's colour", () => {
    expect(productColors([{ color: 'Black' }, { color: 'Brown' }, { color: 'Black' }]).latest).toBe(
      'Black',
    );
  });

  it('matches colours the way the server does, and skips a missing one', () => {
    expect(
      productColors([{ color: 'off-white' }, { color: 'Off-White ' }, {}, { color: ' ' }]),
    ).toEqual({ options: ['Off-White'], latest: 'Off-White' });
  });

  it('is empty for a product without variants', () => {
    expect(productColors([])).toEqual({ options: [], latest: '' });
  });
});
