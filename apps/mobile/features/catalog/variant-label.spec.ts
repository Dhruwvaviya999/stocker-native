import { variantFormSchema } from './schemas';
import {
  formatVariantLabel,
  normalizeVariantColor,
  normalizeVariantSize,
  sizeTypeSchema,
} from './variant-label';

describe('formatVariantLabel', () => {
  it('names a variant as size · colour · size type', () => {
    expect(formatVariantLabel({ size: '9', color: 'Black', sizeType: 'BIG' })).toBe('9 · Black · BIG');
    expect(formatVariantLabel({ size: '5', color: 'Red', sizeType: 'SMALL' })).toBe('5 · Red · SMALL');
  });

  it('skips missing or blank parts (legacy variants)', () => {
    expect(formatVariantLabel({ color: 'Black', sizeType: 'BIG' })).toBe('Black · BIG');
    expect(formatVariantLabel({ size: '9', color: 'Black' })).toBe('9 · Black');
    expect(formatVariantLabel({})).toBe('');
  });

  it('never labels a variant with only its size type', () => {
    expect(formatVariantLabel({ size: ' ', color: '', sizeType: 'BIG' })).toBe('');
  });

  it('keeps BIG and SMALL of the same size and colour distinguishable', () => {
    const big = formatVariantLabel({ size: '9', color: 'Black', sizeType: 'BIG' });
    const small = formatVariantLabel({ size: '9', color: 'Black', sizeType: 'SMALL' });
    expect(big).not.toBe(small);
  });
});

describe('normalisation mirrors the server', () => {
  it.each([
    ['black ', 'Black'],
    ['dark  blue', 'Dark Blue'],
    ['off-white', 'Off-White'],
    ['navy/white', 'Navy/White'],
    ['BLACK', 'Black'],
  ])('colour %p -> %p', (input, expected) => {
    expect(normalizeVariantColor(input)).toBe(expected);
  });

  it.each([
    [' 9 ', '9'],
    ['uk  9', 'UK 9'],
    ['10.5', '10.5'],
  ])('size %p -> %p', (input, expected) => {
    expect(normalizeVariantSize(input)).toBe(expected);
  });
});

describe('sizeTypeSchema', () => {
  it('accepts exactly BIG and SMALL', () => {
    expect(sizeTypeSchema.parse('BIG')).toBe('BIG');
    expect(sizeTypeSchema.parse('SMALL')).toBe('SMALL');
    expect(sizeTypeSchema.safeParse('big').success).toBe(false);
    expect(sizeTypeSchema.safeParse('MEDIUM').success).toBe(false);
  });
});

describe('variantFormSchema', () => {
  const base = {
    sku: '',
    barcode: '',
    size: '9',
    color: 'Black',
    sizeType: 'BIG' as const,
    sellingPrice: '',
    purchasePrice: '',
  };

  it('requires a size', () => {
    const result = variantFormSchema.safeParse({ ...base, size: '  ' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('Size is required.');
  });

  it('requires a colour', () => {
    const result = variantFormSchema.safeParse({ ...base, color: '' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('Colour is required.');
  });

  it('normalises size and colour the way the server stores them', () => {
    const result = variantFormSchema.parse({ ...base, size: 'uk 9 ', color: 'dark  blue ' });
    expect(result.size).toBe('UK 9');
    expect(result.color).toBe('Dark Blue');
  });

  it('rejects an unknown size type', () => {
    expect(variantFormSchema.safeParse({ ...base, sizeType: 'MEDIUM' }).success).toBe(false);
  });
});
