import {
  normalizeVariantColor,
  normalizeVariantSize,
} from '@/modules/catalog/schemas/product-variant.schema';

import { findIdentityDuplicates, type VariantIdentityRow } from './migrate-variant-size-type';

function row(overrides: Partial<VariantIdentityRow>): VariantIdentityRow {
  return {
    id: 'v',
    company: 'c1',
    product: 'p1',
    sku: 'SKU',
    size: '9',
    color: 'Black',
    sizeType: 'BIG',
    ...overrides,
  };
}

describe('variant attribute normalisation', () => {
  it.each([
    ['9', '9'],
    [' 9 ', '9'],
    ['uk 9', 'UK 9'],
    ['UK   9', 'UK 9'],
    ['xl', 'XL'],
  ])('size %p -> %p', (input, expected) => {
    expect(normalizeVariantSize(input)).toBe(expected);
  });

  it.each([
    ['Black', 'Black'],
    ['black ', 'Black'],
    ['BLACK', 'Black'],
    ['dark  blue', 'Dark Blue'],
    ['off-white', 'Off-White'],
    ['navy/white', 'Navy/White'],
  ])('colour %p -> %p', (input, expected) => {
    expect(normalizeVariantColor(input)).toBe(expected);
  });
});

describe('migrate-variant-size-type: findIdentityDuplicates', () => {
  it('groups variants that only differ by casing and whitespace', () => {
    const groups = findIdentityDuplicates([
      row({ id: 'a', color: 'Black' }),
      row({ id: 'b', size: ' 9', color: 'black ' }),
      row({ id: 'c', color: 'White' }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]!.map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('does not treat a different size type as a duplicate', () => {
    expect(findIdentityDuplicates([row({ id: 'a' }), row({ id: 'b', sizeType: 'SMALL' })])).toEqual(
      [],
    );
  });

  it('is scoped per product and per company', () => {
    expect(
      findIdentityDuplicates([
        row({ id: 'a' }),
        row({ id: 'b', product: 'p2' }),
        row({ id: 'c', company: 'c2' }),
      ]),
    ).toEqual([]);
  });
});
