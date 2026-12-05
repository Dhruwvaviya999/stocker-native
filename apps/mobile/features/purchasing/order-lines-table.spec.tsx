/**
 * The purchase order's lines table: lines grouped under their article, a size
 * run in order, and the pieces and amount a supplier's list is checked against.
 */
import { fireEvent, screen } from '@testing-library/react-native';

import { renderWithProviders } from '@/test-utils';

import {
  groupOrderLines,
  OrderLinesTable,
  parseQuantity,
  type OrderLine,
} from './order-lines-table';

function line(overrides: Partial<OrderLine> & Pick<OrderLine, 'variantId'>): OrderLine {
  const base: OrderLine = {
    variantId: overrides.variantId,
    label: 'Nike Air Max · 9 · Black · BIG',
    variantLabel: '9 · Black · BIG',
    sku: 'AIR-9-BLK',
    articleNo: 'AIR-1024',
    articleName: 'Nike Air Max',
    size: '9',
    color: 'Black',
    sizeType: 'BIG',
    quantity: '1',
    unitPrice: '3000',
  };
  return { ...base, ...overrides };
}

const ids = (lines: readonly OrderLine[]): string[] => lines.map((entry) => entry.variantId);

describe('groupOrderLines', () => {
  it('puts each article under one heading, in the order articles were first added', () => {
    const groups = groupOrderLines([
      line({ variantId: 'air-9' }),
      line({ variantId: 'peg-8', articleNo: 'PEG-2048', articleName: 'Nike Pegasus' }),
      line({ variantId: 'air-10', size: '10' }),
    ]);

    expect(groups.map((group) => group.articleName)).toEqual(['Nike Air Max', 'Nike Pegasus']);
    expect(ids(groups[0]!.lines)).toEqual(['air-9', 'air-10']);
    expect(ids(groups[1]!.lines)).toEqual(['peg-8']);
  });

  it('reads a size run in number order, not text order', () => {
    const [group] = groupOrderLines([
      line({ variantId: 'v10', size: '10' }),
      line({ variantId: 'v6', size: '6' }),
      line({ variantId: 'v8', size: '8' }),
    ]);

    expect(ids(group!.lines)).toEqual(['v6', 'v8', 'v10']);
  });

  it('keeps each colour together, and SMALL sizes ahead of BIG ones', () => {
    const [group] = groupOrderLines([
      line({ variantId: 'white-7', color: 'White', size: '7' }),
      line({ variantId: 'black-8', color: 'Black', size: '8' }),
      line({ variantId: 'black-7-big', color: 'Black', size: '7' }),
      line({ variantId: 'black-7-small', color: 'Black', size: '7', sizeType: 'SMALL' }),
    ]);

    expect(ids(group!.lines)).toEqual(['black-7-small', 'black-7-big', 'black-8', 'white-7']);
  });

  it('groups by article name when a line has no article number', () => {
    const groups = groupOrderLines([
      line({ variantId: 'a', articleNo: '', articleName: 'Unknown item' }),
      line({ variantId: 'b', articleNo: '', articleName: 'Unknown item' }),
    ]);

    expect(groups).toHaveLength(1);
  });
});

describe('parseQuantity', () => {
  it('takes whole numbers only', () => {
    expect(parseQuantity(' 12 ')).toBe(12);
    expect(parseQuantity('0')).toBe(0);
    expect(parseQuantity('')).toBeNull();
    expect(parseQuantity('1.5')).toBeNull();
    expect(parseQuantity('-2')).toBeNull();
  });
});

describe('OrderLinesTable', () => {
  const lines = [
    line({ variantId: 'air-9', quantity: '2', unitPrice: '3000' }),
    line({
      variantId: 'air-8',
      size: '8',
      variantLabel: '8 · Black · BIG',
      label: 'Nike Air Max · 8 · Black · BIG',
      quantity: '3',
      unitPrice: '3000',
    }),
    line({
      variantId: 'peg-8',
      articleNo: 'PEG-2048',
      articleName: 'Nike Pegasus',
      variantLabel: '8 · White · BIG',
      label: 'Nike Pegasus · 8 · White · BIG',
      color: 'White',
      size: '8',
      quantity: '1',
      unitPrice: '4150.50',
    }),
  ];

  async function render(overrides: { showErrors?: boolean; lines?: OrderLine[] } = {}) {
    const onChange = jest.fn();
    const onRemove = jest.fn();
    await renderWithProviders(
      <OrderLinesTable
        lines={overrides.lines ?? lines}
        showErrors={overrides.showErrors ?? false}
        onChange={onChange}
        onRemove={onRemove}
      />,
    );
    return { onChange, onRemove };
  }

  it('totals each article on its heading: pieces and amount', async () => {
    await render();

    expect(screen.getByLabelText('Nike Air Max, AIR-1024, 5 pieces, ₹15,000')).toBeTruthy();
    expect(screen.getByLabelText('Nike Pegasus, PEG-2048, 1 piece, ₹4,150.50')).toBeTruthy();
  });

  it('totals the whole order on the last row', async () => {
    await render();

    expect(screen.getByLabelText('Subtotal, 3 items, 6 pieces, ₹19,150.50')).toBeTruthy();
  });

  it('lists the size run in order under its article', async () => {
    await render();

    const quantities = screen.getAllByLabelText(/^Quantity for /);
    expect(quantities.map((field) => field.props.accessibilityLabel)).toEqual([
      'Quantity for Nike Air Max · 8 · Black · BIG',
      'Quantity for Nike Air Max · 9 · Black · BIG',
      'Quantity for Nike Pegasus · 8 · White · BIG',
    ]);
  });

  it('edits a quantity and a price in place', async () => {
    const { onChange } = await render();

    await fireEvent.changeText(
      screen.getByLabelText('Quantity for Nike Pegasus · 8 · White · BIG'),
      '6',
    );
    await fireEvent.changeText(
      screen.getByLabelText('Unit price for Nike Pegasus · 8 · White · BIG'),
      '4000',
    );

    expect(onChange).toHaveBeenCalledWith('peg-8', { quantity: '6' });
    expect(onChange).toHaveBeenCalledWith('peg-8', { unitPrice: '4000' });
  });

  it('removes a line by name', async () => {
    const { onRemove } = await render();

    await fireEvent.press(screen.getByLabelText('Remove Nike Air Max · 9 · Black · BIG'));

    expect(onRemove).toHaveBeenCalledWith('air-9');
  });

  it('shows the SKU for a variant with neither size nor colour', async () => {
    await render({
      lines: [line({ variantId: 'plain', variantLabel: '', sku: 'PLAIN-001', label: 'Socks' })],
    });

    expect(screen.getByText('PLAIN-001')).toBeTruthy();
  });

  const bad = [line({ variantId: 'air-9', quantity: '0', unitPrice: 'abc' })];

  it('does not flag a cell while the order is still being typed', async () => {
    await render({ lines: bad });

    expect(
      screen.getByLabelText('Quantity for Nike Air Max · 9 · Black · BIG').props.accessibilityHint,
    ).toBeUndefined();
  });

  it('says what is wrong with an invalid cell once a save has been tried', async () => {
    await render({ lines: bad, showErrors: true });

    expect(
      screen.getByLabelText('Quantity for Nike Air Max · 9 · Black · BIG').props.accessibilityHint,
    ).toBe('Enter a whole number, 1 or more');
    expect(
      screen.getByLabelText('Unit price for Nike Air Max · 9 · Black · BIG').props
        .accessibilityHint,
    ).toBe('Enter a price in rupees');
  });
});
