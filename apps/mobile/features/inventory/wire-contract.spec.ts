/**
 * The enum values that cross the wire, asserted against literal strings.
 *
 * ==================== WHY THIS FILE EXISTS ====================
 * Phase 12 shipped `stockState` on the mobile side as
 * `z.enum(['normal', 'low', 'out_of_stock'])` while the server has always sent
 * `NORMAL` / `LOW` / `OUT_OF_STOCK`. Every real inventory response would have
 * failed to parse, and the inventory screen would have shown an error against a
 * perfectly healthy API.
 *
 * Nothing caught it. The screen specs mock `features/inventory/api`, so the Zod
 * schemas were never handed a payload — they were bypassed entirely by fixtures
 * written in the same wrong vocabulary as the code. The API's own e2e suite used
 * the server enum, so it was right about the server and silent about the client.
 *
 * A manual HTTP walkthrough found it. This file is what should have.
 *
 * ==================== HOW TO KEEP IT HONEST ====================
 * Every literal below is copied from the server's enum definitions, NOT
 * generated from the client's own types — a test that imported
 * `PersistedStockState` and asserted the schema accepts it would pass whatever
 * the schema said, which is exactly the tautology that let this through.
 *
 * When a server enum gains a member, this file fails until somebody copies the
 * new string across. That is the point.
 * ==============================================================
 */

import {
  inventoryLocationSchema,
  inventorySchema,
  movementReferenceTypeSchema,
  movementTypeSchema,
  persistedStockStateSchema,
} from './types';

/*
 * From `apps/api/src/modules/inventory/enums/stock-state.enum.ts`.
 */
const SERVER_STOCK_STATES = ['NORMAL', 'LOW', 'OUT_OF_STOCK'] as const;

/*
 * From `apps/api/src/modules/inventory/enums/inventory-location.enum.ts`.
 */
const SERVER_LOCATIONS = ['SHOP', 'GODOWN'] as const;

/*
 * From `apps/api/src/modules/inventory/enums/movement-type.enum.ts`.
 */
const SERVER_MOVEMENT_TYPES = [
  'PURCHASE',
  'SALE',
  'TRANSFER_OUT',
  'TRANSFER_IN',
  'ADJUSTMENT',
  'RETURN',
] as const;

const SERVER_MOVEMENT_REFERENCE_TYPES = ['PURCHASE', 'SALE'] as const;

describe('stock state', () => {
  it.each(SERVER_STOCK_STATES)('accepts %s, exactly as the server sends it', (value) => {
    expect(persistedStockStateSchema.parse(value)).toBe(value);
  });

  it('rejects the lowercase spelling that shipped in Phase 12', () => {
    // Not pedantry: silently accepting both would put two vocabularies in the
    // app and let a comparison against the wrong one look correct.
    for (const wrong of ['normal', 'low', 'out_of_stock']) {
      expect(persistedStockStateSchema.safeParse(wrong).success).toBe(false);
    }
  });

  it('accepts no value the server cannot produce', () => {
    for (const wrong of ['UNKNOWN', 'IN_STOCK', '', 'OUT']) {
      expect(persistedStockStateSchema.safeParse(wrong).success).toBe(false);
    }
  });
});

describe('inventory location', () => {
  it.each(SERVER_LOCATIONS)('accepts %s', (value) => {
    expect(inventoryLocationSchema.parse(value)).toBe(value);
  });

  it('rejects a third location', () => {
    // Sections 4 and 41: two locations, from the domain enum, and no more.
    expect(inventoryLocationSchema.safeParse('WAREHOUSE').success).toBe(false);
  });
});

describe('movement type', () => {
  it.each(SERVER_MOVEMENT_TYPES)('accepts %s', (value) => {
    expect(movementTypeSchema.parse(value)).toBe(value);
  });

  it.each(SERVER_MOVEMENT_REFERENCE_TYPES)('accepts %s as a reference type', (value) => {
    expect(movementReferenceTypeSchema.parse(value)).toBe(value);
  });
});

describe('a whole inventory position, as the server actually sends one', () => {
  /*
   * Copied from a real response body captured during the Phase 13 walkthrough
   * against a live API, with ids shortened. Parsing THIS is the assertion —
   * a fixture written from the client's own types would prove nothing.
   */
  const WIRE_PAYLOAD = {
    id: '68af1a2b3c4d5e6f70819200',
    location: 'SHOP',
    quantity: 13,
    product: {
      productId: '68af1a2b3c4d5e6f70819100',
      articleNo: 'P13-1787814314379',
      articleName: 'Nike Air Max',
      variantId: '68af1a2b3c4d5e6f70819101',
      sku: 'P13-1787814314379-9-BLACK',
      size: '9',
      color: 'Black',
    },
    updatedAt: '2026-08-27T07:05:14.379Z',
    stockState: 'LOW',
    reorderPoint: 15,
    reorderTarget: 40,
    isReorderEnabled: true,
    suggestedReplenishment: 27,
  };

  it('parses', () => {
    const parsed = inventorySchema.parse(WIRE_PAYLOAD);

    expect(parsed.stockState).toBe('LOW');
    expect(parsed.reorderPoint).toBe(15);
    expect(parsed.suggestedReplenishment).toBe(27);
  });

  it('still parses a position written before Phase 12 existed', () => {
    // The reorder fields default rather than being required, so a persisted
    // cache entry from an earlier build renders as "nothing configured" instead
    // of blanking the screen.
    const { stockState, reorderPoint, reorderTarget, isReorderEnabled, suggestedReplenishment, ...legacy } =
      WIRE_PAYLOAD;
    void stockState;
    void reorderPoint;
    void reorderTarget;
    void isReorderEnabled;
    void suggestedReplenishment;

    const parsed = inventorySchema.parse(legacy);

    expect(parsed.stockState).toBe('NORMAL');
    expect(parsed.reorderPoint).toBeNull();
    expect(parsed.isReorderEnabled).toBe(true);
  });
});
