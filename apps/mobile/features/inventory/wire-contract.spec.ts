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
 * The payloads go through the REAL transport functions rather than through a
 * schema this file picked. `fetchInventory` and friends each choose their own
 * schema; asserting against a schema chosen here would prove that schema
 * correct while an endpoint quietly used a different one.
 *
 * When a server enum gains a member, this file fails until somebody copies the
 * new string across. That is the point.
 * ==============================================================
 */

jest.mock('@/lib/api', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/lib/api'),
  apiGet: jest.fn(),
  apiPatch: jest.fn(),
  apiPost: jest.fn(),
}));

import { apiGet, apiPatch, apiPost } from '@/lib/api';

import {
  fetchInventory,
  fetchInventoryDetail,
  fetchLowStock,
  fetchTransfer,
  fetchTransfers,
  fetchProductPositions,
  fetchVariantPositions,
  recordOpeningStock,
  stockAdjust,
  stockIn,
  stockTransfer,
  stockTransferBatch,
  updateReorderSettings,
} from './api';
import {
  ATTENTION_STOCK_STATES,
  EMPTY_INVENTORY_FILTERS,
  INVENTORY_SORTS,
  inventoryLocationSchema,
  inventorySchema,
  movementReferenceTypeSchema,
  movementTypeSchema,
  persistedStockStateSchema,
  STOCK_STATES,
} from './types';

const mockGet = apiGet as jest.MockedFunction<typeof apiGet>;
const mockPatch = apiPatch as jest.MockedFunction<typeof apiPatch>;
const mockPost = apiPost as jest.MockedFunction<typeof apiPost>;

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
  'PURCHASE_RETURN',
  'SALES_RETURN',
] as const;

/*
 * From `MovementReferenceType` in the same file. This list once read
 * ['PURCHASE', 'SALE']: no movement written by receiving a purchase order would
 * parse, and the movement history failed on the first delivery.
 */
const SERVER_MOVEMENT_REFERENCE_TYPES = ['PURCHASE_ORDER', 'SALE', 'TRANSFER'] as const;

/*
 * From `apps/api/src/modules/inventory/dto/inventory-request.dto.ts`. These are
 * the REQUEST side and they are lowercase — a different vocabulary from the
 * persisted state above, and deliberately so: `in_stock` and `attention` are
 * questions a caller asks, not states a position can be in.
 *
 * They belong in this file for the same reason the response values do. Sending
 * `LOW` where the server's `StockStateFilter` expects `low` is the mirror image
 * of the Phase 12 defect, equally invisible to a mocked screen test, and it
 * would come back as a validation error on a filter chip.
 */
const SERVER_STOCK_STATE_FILTERS = ['in_stock', 'low', 'attention', 'out'] as const;
const SERVER_INVENTORY_SORTS = ['recent', 'oldest', 'quantity_asc', 'quantity_desc'] as const;

/** The lowercase spellings that shipped in Phase 12, kept as rejection cases. */
const PHASE_12_WRONG = ['normal', 'low', 'out_of_stock'] as const;

/* -------------------------------------------------------------------------- */
/* Server-shaped payloads                                                     */
/* -------------------------------------------------------------------------- */

/**
 * One position exactly as the API writes it.
 *
 * Copied from a response body captured during the Phase 13 walkthrough against
 * a live API, with ids shortened. `stockState` is a plain `string` so a wrong
 * value is a RUNTIME failure rather than a compile error — a fixture typed as
 * `PersistedStockState` could not express the payload this file exists to
 * reject.
 */
function serverPosition(stockState: string, overrides: Record<string, unknown> = {}): unknown {
  return {
    id: '68af1a2b3c4d5e6f70819200',
    location: 'SHOP',
    quantity: 13,
    product: {
      productId: '68af1a2b3c4d5e6f70819100',
      articleNo: 'P13-1787814314379',
      articleName: 'Nike Air Max',
      variantId: '68af1a2b3c4d5e6f70819101',
      sku: 'P13-1787814314379-9-BLACK',
      sizeType: 'BIG' as const,
      size: '9',
      color: 'Black',
    },
    updatedAt: '2026-08-27T07:05:14.379Z',
    stockState,
    reorderPoint: 15,
    reorderTarget: 40,
    isReorderEnabled: true,
    suggestedReplenishment: 27,
    ...overrides,
  };
}

function serverMovement(): unknown {
  return {
    id: '68af1a2b3c4d5e6f70819300',
    type: 'ADJUSTMENT',
    quantity: -2,
    location: 'SHOP',
    inventoryBefore: 15,
    inventoryAfter: 13,
    reason: 'Cycle count',
    idempotencyKey: 'walkthrough-adjust-0001',
    performedBy: { id: '68af1a2b3c4d5e6f70819001', name: 'Priya' },
    createdAt: '2026-08-27T07:05:14.379Z',
    product: null,
  };
}

function serverPage(items: unknown[]): unknown {
  return {
    items,
    meta: { page: 1, limit: 20, total: items.length, totalPages: 1, hasMore: false },
  };
}

const LIST_QUERY = { ...EMPTY_INVENTORY_FILTERS, page: 1, limit: 20 };
const LOW_STOCK_QUERY = { page: 1, limit: 20, state: null, location: null, search: '' };

/* -------------------------------------------------------------------------- */
/* The vocabulary itself                                                      */
/* -------------------------------------------------------------------------- */

describe('stock state', () => {
  it.each(SERVER_STOCK_STATES)('accepts %s, exactly as the server sends it', (value) => {
    expect(persistedStockStateSchema.parse(value)).toBe(value);
  });

  it('rejects the lowercase spelling that shipped in Phase 12', () => {
    // Not pedantry: silently accepting both would put two vocabularies in the
    // app and let a comparison against the wrong one look correct.
    for (const wrong of PHASE_12_WRONG) {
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

  it('rejects the generic RETURN that was split into PURCHASE_RETURN and SALES_RETURN', () => {
    expect(movementTypeSchema.safeParse('RETURN').success).toBe(false);
  });

  it('accepts exactly the reference types the server can produce', () => {
    expect([...movementReferenceTypeSchema.options].sort()).toEqual(
      [...SERVER_MOVEMENT_REFERENCE_TYPES].sort(),
    );
    expect(movementReferenceTypeSchema.safeParse('PURCHASE').success).toBe(false);
  });

  it('accepts no value the server cannot produce', () => {
    expect([...movementTypeSchema.options].sort()).toEqual([...SERVER_MOVEMENT_TYPES].sort());
  });
});

describe('the request side, which is a contract too', () => {
  it('sends the stock-state FILTER in the server’s lowercase vocabulary', () => {
    expect([...STOCK_STATES]).toEqual([...SERVER_STOCK_STATE_FILTERS]);
  });

  it('sends sort keys the server’s allowlist recognises', () => {
    expect([...INVENTORY_SORTS]).toEqual([...SERVER_INVENTORY_SORTS]);
  });

  it('sends the low-stock `state` parameter in the PERSISTED vocabulary', () => {
    /*
     * The one place the two vocabularies meet. `GET /inventory/low-stock`
     * validates its `state` against `ATTENTION_STATES` — the persisted enum,
     * uppercase — while `GET /inventory` validates `stockState` against the
     * lowercase filter enum. Two parameters, two vocabularies, one screen away
     * from each other.
     */
    expect([...ATTENTION_STOCK_STATES]).toEqual(['LOW', 'OUT_OF_STOCK']);
  });
});

/* -------------------------------------------------------------------------- */
/* Every response that carries a stock state                                  */
/* -------------------------------------------------------------------------- */

describe('every endpoint that returns a stock state parses the real thing', () => {
  /*
   * One endpoint proving it parses proves nothing about the others: they do not
   * share a schema by accident, they share it by choice, and a choice can be
   * changed one endpoint at a time. So each is driven here, at each of the
   * three states.
   */
  describe.each(SERVER_STOCK_STATES)('with stockState "%s"', (state) => {
    it('GET /inventory', async () => {
      mockGet.mockResolvedValueOnce(serverPage([serverPosition(state)]));

      const page = await fetchInventory(LIST_QUERY);

      expect(page.items[0]?.stockState).toBe(state);
      expect(page.meta.total).toBe(1);
    });

    it('GET /inventory/low-stock', async () => {
      mockGet.mockResolvedValueOnce(serverPage([serverPosition(state)]));

      const page = await fetchLowStock(LOW_STOCK_QUERY);

      expect(page.items[0]?.stockState).toBe(state);
    });

    it('GET /inventory/variants/:id/positions', async () => {
      mockGet.mockResolvedValueOnce([
        serverPosition(state),
        serverPosition(state, { id: '68af1a2b3c4d5e6f70819201', location: 'GODOWN' }),
      ]);

      const positions = await fetchVariantPositions('68af1a2b3c4d5e6f70819101');

      expect(positions.map((position) => position.stockState)).toEqual([state, state]);
    });

    it('GET /inventory/:id', async () => {
      mockGet.mockResolvedValueOnce({
        inventory: serverPosition(state),
        recentMovements: [serverMovement()],
      });

      const detail = await fetchInventoryDetail('68af1a2b3c4d5e6f70819200');

      expect(detail.inventory.stockState).toBe(state);
      expect(detail.recentMovements).toHaveLength(1);
    });

    it('PATCH /inventory/:id/reorder-settings', async () => {
      mockPatch.mockResolvedValueOnce({
        inventory: serverPosition(state),
        recentMovements: [],
      });

      const detail = await updateReorderSettings('68af1a2b3c4d5e6f70819200', {
        reorderPoint: 15,
      });

      expect(detail.inventory.stockState).toBe(state);
    });

    it('POST /inventory/stock-in', async () => {
      mockPost.mockResolvedValueOnce({
        inventory: [serverPosition(state)],
        movements: [serverMovement()],
        replayed: false,
      });

      const result = await stockIn({
        variant: '68af1a2b3c4d5e6f70819101',
        location: 'SHOP',
        quantity: 5,
        idempotencyKey: 'wire-contract-in-0001',
      });

      expect(result.inventory[0]?.stockState).toBe(state);
      expect(result.replayed).toBe(false);
    });

    it('POST /inventory/adjustments', async () => {
      mockPost.mockResolvedValueOnce({
        inventory: [serverPosition(state)],
        movements: [serverMovement()],
        replayed: false,
      });

      const result = await stockAdjust({
        variant: '68af1a2b3c4d5e6f70819101',
        location: 'SHOP',
        physicalQuantity: 13,
        reason: 'Cycle count',
        idempotencyKey: 'wire-contract-adjust-0001',
      });

      expect(result.inventory[0]?.stockState).toBe(state);
    });

    it('POST /inventory/transfers, which answers with BOTH positions', async () => {
      mockPost.mockResolvedValueOnce({
        inventory: [
          serverPosition(state),
          serverPosition(state, { id: '68af1a2b3c4d5e6f70819201', location: 'GODOWN' }),
        ],
        movements: [serverMovement(), serverMovement()],
        replayed: false,
      });

      const result = await stockTransfer({
        variant: '68af1a2b3c4d5e6f70819101',
        fromLocation: 'SHOP',
        toLocation: 'GODOWN',
        quantity: 5,
        idempotencyKey: 'wire-contract-transfer-0001',
      });

      expect(result.inventory.map((position) => position.stockState)).toEqual([state, state]);
    });
  });
});

describe('the lowercase spelling is refused wherever it appears', () => {
  /*
   * Strictness has to survive the CONTAINERS. A schema that rejects a bare
   * `'low'` but is reached through an array, a page envelope or a mutation
   * result that happens to be lenient would still let the wrong vocabulary in.
   */
  it.each(PHASE_12_WRONG)('GET /inventory refuses "%s"', async (wrong) => {
    mockGet.mockResolvedValueOnce(serverPage([serverPosition(wrong)]));

    await expect(fetchInventory(LIST_QUERY)).rejects.toThrow();
  });

  it.each(PHASE_12_WRONG)('GET /inventory/low-stock refuses "%s"', async (wrong) => {
    mockGet.mockResolvedValueOnce(serverPage([serverPosition(wrong)]));

    await expect(fetchLowStock(LOW_STOCK_QUERY)).rejects.toThrow();
  });

  it.each(PHASE_12_WRONG)('GET /inventory/:id refuses "%s"', async (wrong) => {
    mockGet.mockResolvedValueOnce({
      inventory: serverPosition(wrong),
      recentMovements: [],
    });

    await expect(fetchInventoryDetail('68af1a2b3c4d5e6f70819200')).rejects.toThrow();
  });

  it.each(PHASE_12_WRONG)('a stock operation refuses "%s"', async (wrong) => {
    mockPost.mockResolvedValueOnce({
      inventory: [serverPosition(wrong)],
      movements: [serverMovement()],
      replayed: false,
    });

    await expect(
      stockIn({
        variant: '68af1a2b3c4d5e6f70819101',
        location: 'SHOP',
        quantity: 5,
        idempotencyKey: 'wire-contract-in-0002',
      }),
    ).rejects.toThrow();
  });
});

describe('a whole inventory position, as the server actually sends one', () => {
  it('parses', () => {
    const parsed = inventorySchema.parse(serverPosition('LOW'));

    expect(parsed.stockState).toBe('LOW');
    expect(parsed.reorderPoint).toBe(15);
    expect(parsed.suggestedReplenishment).toBe(27);
  });

  it('still parses a position written before Phase 12 existed', () => {
    // The reorder fields default rather than being required, so a persisted
    // cache entry from an earlier build renders as "nothing configured" instead
    // of blanking the screen.
    const {
      stockState,
      reorderPoint,
      reorderTarget,
      isReorderEnabled,
      suggestedReplenishment,
      ...legacy
    } = serverPosition('LOW') as Record<string, unknown>;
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

/* -------------------------------------------------------------------------- */
/* Transfer records                                                           */
/* -------------------------------------------------------------------------- */

/** A transfer record as `GET /inventory/transfers` and a transfer's result carry it. */
function serverTransfer(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: '68af1a2b3c4d5e6f70819400',
    transferNumber: 'TR-2026-000012',
    fromLocation: 'GODOWN',
    toLocation: 'SHOP',
    lines: [
      { quantity: 4, product: null },
      { quantity: 2, product: null },
    ],
    totalQuantity: 6,
    reason: 'Weekend display',
    transferredBy: { id: '68af1a2b3c4d5e6f70819001', name: 'Priya' },
    createdAt: '2026-11-27T07:05:14.379Z',
    ...overrides,
  };
}

function transferLeg(type: 'TRANSFER_OUT' | 'TRANSFER_IN'): unknown {
  return {
    ...(serverMovement() as Record<string, unknown>),
    type,
    quantity: 6,
    referenceType: 'TRANSFER',
    referenceId: '68af1a2b3c4d5e6f70819400',
  };
}

describe('transfer records', () => {
  it('POST /inventory/transfers carries the record, and legs that point at it', async () => {
    mockPost.mockResolvedValueOnce({
      inventory: [serverPosition('NORMAL')],
      movements: [transferLeg('TRANSFER_OUT'), transferLeg('TRANSFER_IN')],
      replayed: false,
      transfer: serverTransfer(),
    });

    const result = await stockTransfer({
      variant: '68af1a2b3c4d5e6f70819101',
      fromLocation: 'GODOWN',
      toLocation: 'SHOP',
      quantity: 6,
      idempotencyKey: 'wire-contract-transfer-0002',
    });

    expect(result.transfer?.transferNumber).toBe('TR-2026-000012');
    expect(result.movements.map((movement) => movement.referenceId)).toEqual([
      '68af1a2b3c4d5e6f70819400',
      '68af1a2b3c4d5e6f70819400',
    ]);
  });

  it('accepts a null record, for a replay of a transfer made before records existed', async () => {
    mockPost.mockResolvedValueOnce({
      inventory: [serverPosition('NORMAL')],
      movements: [serverMovement()],
      replayed: true,
      transfer: null,
    });

    const result = await stockTransfer({
      variant: '68af1a2b3c4d5e6f70819101',
      fromLocation: 'GODOWN',
      toLocation: 'SHOP',
      quantity: 6,
      idempotencyKey: 'wire-contract-transfer-0003',
    });

    expect(result.transfer).toBeNull();
  });

  it('GET /inventory/transfers sends the variant scope and parses the page', async () => {
    mockGet.mockResolvedValueOnce(serverPage([serverTransfer()]));

    const page = await fetchTransfers({ page: 2, limit: 25, variantId: 'v-1' });

    expect(mockGet.mock.calls[0]?.[0]).toBe('/api/v1/inventory/transfers?page=2&limit=25&variant=v-1');
    expect(page.items[0]?.transferNumber).toBe('TR-2026-000012');
  });

  it('GET /inventory/transfers omits the variant when unscoped', async () => {
    mockGet.mockResolvedValueOnce(serverPage([]));

    await fetchTransfers({ page: 1, limit: 25, variantId: null });

    expect(mockGet.mock.calls[0]?.[0]).toBe('/api/v1/inventory/transfers?page=1&limit=25');
  });
});

describe('multi-item transfers', () => {
  it('POST /inventory/transfers/batch sends exactly the lines, and parses the record', async () => {
    mockPost.mockResolvedValueOnce({
      inventory: [serverPosition('NORMAL')],
      movements: [transferLeg('TRANSFER_OUT'), transferLeg('TRANSFER_IN')],
      replayed: false,
      transfer: serverTransfer(),
    });

    const input = {
      fromLocation: 'GODOWN' as const,
      toLocation: 'SHOP' as const,
      lines: [
        { variant: 'v-1', quantity: 4 },
        { variant: 'v-2', quantity: 2 },
      ],
      idempotencyKey: 'wire-contract-batch-0001',
    };
    const result = await stockTransferBatch(input);

    expect(mockPost).toHaveBeenCalledWith('/api/v1/inventory/transfers/batch', input);
    expect(result.transfer?.lines).toHaveLength(2);
    expect(result.transfer?.totalQuantity).toBe(6);
  });

  it('GET /inventory/transfers/:id parses one record', async () => {
    mockGet.mockResolvedValueOnce(serverTransfer());

    const transfer = await fetchTransfer('68af1a2b3c4d5e6f70819400');

    expect(mockGet.mock.calls[0]?.[0]).toBe('/api/v1/inventory/transfers/68af1a2b3c4d5e6f70819400');
    expect(transfer.transferNumber).toBe('TR-2026-000012');
  });

  it('rejects a record without lines', async () => {
    mockGet.mockResolvedValueOnce(serverTransfer({ lines: [] }));

    await expect(fetchTransfer('x')).rejects.toThrow();
  });
});

describe('opening stock', () => {
  it('POST /inventory/opening-stock sends the lines as given and parses one position per line', async () => {
    mockPost.mockResolvedValueOnce({
      inventory: [
        serverPosition('NORMAL'),
        serverPosition('NORMAL', { id: '68af1a2b3c4d5e6f70819201', location: 'GODOWN' }),
      ],
      movements: [serverMovement(), serverMovement()],
      replayed: false,
    });

    const input = {
      lines: [
        { variant: '68af1a2b3c4d5e6f70819101', location: 'SHOP' as const, quantity: 4 },
        { variant: '68af1a2b3c4d5e6f70819101', location: 'GODOWN' as const, quantity: 12 },
      ],
      note: 'Counted 3 Dec',
      idempotencyKey: 'wire-contract-opening-0001',
    };
    const result = await recordOpeningStock(input);

    expect(mockPost).toHaveBeenCalledWith('/api/v1/inventory/opening-stock', input);
    expect(result.inventory.map((position) => position.location)).toEqual(['SHOP', 'GODOWN']);
    expect(result.replayed).toBe(false);
  });

  it('GET /inventory?product= collects every page of one product', async () => {
    mockGet
      .mockResolvedValueOnce({
        items: [serverPosition('NORMAL')],
        meta: { page: 1, limit: 100, total: 2, totalPages: 2, hasMore: true },
      })
      .mockResolvedValueOnce({
        items: [serverPosition('NORMAL', { id: '68af1a2b3c4d5e6f70819201', location: 'GODOWN' })],
        meta: { page: 2, limit: 100, total: 2, totalPages: 2, hasMore: false },
      });

    const positions = await fetchProductPositions('68af1a2b3c4d5e6f70819100');

    expect(positions.map((position) => position.location)).toEqual(['SHOP', 'GODOWN']);
    expect(mockGet.mock.calls[0]?.[0]).toBe(
      '/api/v1/inventory?product=68af1a2b3c4d5e6f70819100&page=1&limit=100',
    );
    expect(mockGet.mock.calls[1]?.[0]).toBe(
      '/api/v1/inventory?product=68af1a2b3c4d5e6f70819100&page=2&limit=100',
    );
  });
});
