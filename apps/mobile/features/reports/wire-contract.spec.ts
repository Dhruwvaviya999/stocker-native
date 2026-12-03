/**
 * Report payloads that carry the split return movement types.
 *
 * Mirrors `apps/api/src/modules/reports/inventory-report.service.ts`: returns
 * are reported by direction — `unitsReturned` / `returned` are SALES_RETURN
 * (customers bringing goods back) and `unitsReturnedToSupplier` /
 * `returnedToSupplier` are PURCHASE_RETURN.
 */
import { movementSummarySchema, movementTrendSchema } from './types';

const PERIOD = {
  from: '2026-08-01T00:00:00.000Z',
  to: '2026-09-01T00:00:00.000Z',
  tzOffsetMinutes: 330,
};

describe('inventory movement summary', () => {
  const base = {
    rows: [
      { type: 'SALES_RETURN', movements: 1, units: 4, netUnits: 4 },
      { type: 'PURCHASE_RETURN', movements: 1, units: 2, netUnits: -2 },
    ],
    unitsReceived: 10,
    unitsIssued: 3,
    unitsReturned: 4,
    unitsReturnedToSupplier: 2,
    unitsTransferred: 0,
    netAdjustmentUnits: 0,
  };

  it('parses both return directions', () => {
    const parsed = movementSummarySchema.parse({ period: PERIOD, ...base });
    expect(parsed.unitsReturnedToSupplier).toBe(2);
  });

  it('refuses a summary without unitsReturnedToSupplier', () => {
    const { unitsReturnedToSupplier: _dropped, ...withoutField } = base;
    expect(movementSummarySchema.safeParse({ period: PERIOD, ...withoutField }).success).toBe(false);
  });

  it('refuses a row typed with the retired RETURN', () => {
    expect(
      movementSummarySchema.safeParse({
        period: PERIOD,
        ...base,
        rows: [{ type: 'RETURN', movements: 1, units: 4, netUnits: 4 }],
      }).success,
    ).toBe(false);
  });
});

describe('inventory movement trend', () => {
  it('parses returnedToSupplier on every point', () => {
    const parsed = movementTrendSchema.parse({
      period: PERIOD,
      bucket: 'DAY',
      points: [
        {
          bucketStart: '2026-08-01T00:00:00.000Z',
          received: 5,
          issued: 1,
          returned: 1,
          returnedToSupplier: 2,
          adjusted: 0,
        },
      ],
    });
    expect(parsed.points[0]?.returnedToSupplier).toBe(2);
  });
});
