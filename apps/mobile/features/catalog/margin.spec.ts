import {
  formatMargin,
  marginFromPrices,
  MARGIN_PRESETS_BPS,
  parseMargin,
  purchaseFromMargin,
} from './margin';

describe('parseMargin', () => {
  it.each([
    ['30', 3000],
    ['30.5', 3050],
    ['7.25', 725],
    ['.5', 50],
    ['0', 0],
    ['99.99', 9999],
    [' 25 ', 2500],
  ])('reads %p as %p basis points', (input, bps) => {
    expect(parseMargin(input)).toBe(bps);
  });

  it.each(['', '.', '100', '120', '30.123', '-5', 'abc', '3,5'])('refuses %p', (input) => {
    expect(parseMargin(input)).toBeNull();
  });
});

describe('formatMargin', () => {
  it.each([
    [3000, '30'],
    [3050, '30.5'],
    [725, '7.25'],
    [0, '0'],
    [-1000, '-10'],
  ])('shows %p basis points as %p', (bps, text) => {
    expect(formatMargin(bps)).toBe(text);
  });

  it('round-trips every preset through the field', () => {
    for (const bps of MARGIN_PRESETS_BPS) {
      expect(parseMargin(formatMargin(bps))).toBe(bps);
    }
  });
});

describe('purchaseFromMargin', () => {
  it('takes the margin off the selling price', () => {
    // ₹1,000 MRP at 30% -> ₹700.
    expect(purchaseFromMargin(100_000, 3000)).toBe(70_000);
  });

  it('rounds to the nearest paisa', () => {
    // ₹4,999 at 33.33% -> ₹3,332.83 (333,283.33 paise).
    expect(purchaseFromMargin(499_900, 3333)).toBe(333_283);
  });

  it('leaves the full price at no margin', () => {
    expect(purchaseFromMargin(499_900, 0)).toBe(499_900);
  });
});

describe('marginFromPrices', () => {
  it('is the share of the selling price that the purchase price leaves', () => {
    expect(marginFromPrices(100_000, 70_000)).toBe(3000);
    expect(marginFromPrices(499_900, 300_000)).toBe(3999);
  });

  it('goes negative when buying above the selling price', () => {
    expect(marginFromPrices(100_000, 110_000)).toBe(-1000);
  });

  it('has nothing to say without a selling price', () => {
    expect(marginFromPrices(0, 70_000)).toBeNull();
  });

  it('agrees with purchaseFromMargin', () => {
    for (const bps of MARGIN_PRESETS_BPS) {
      expect(marginFromPrices(250_000, purchaseFromMargin(250_000, bps))).toBe(bps);
    }
  });
});
