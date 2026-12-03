/**
 * The stock-state rule, tested in isolation.
 *
 * Pure functions, no database, no Nest container. That is the point: this file
 * is the specification of when a position is LOW and when somebody hears about
 * it, and it should be readable and runnable without infrastructure.
 *
 * The AGREEMENT between this rule and its MongoDB translation is asserted
 * separately, in `notifications.e2e.spec.ts`, because that needs a server to
 * evaluate the pipeline. Both halves matter: this file says what the rule is,
 * that one says the database implements the same one.
 */
import { StockState } from './enums/stock-state.enum';
import {
  MAX_REORDER_VALUE,
  calculateStockState,
  shouldNotifyTransition,
  suggestedReplenishment,
} from './stock-state';

describe('calculateStockState', () => {
  describe('with no reorder policy', () => {
    it('reports an empty position as out of stock', () => {
      expect(calculateStockState(0, null)).toBe(StockState.OUT_OF_STOCK);
      expect(calculateStockState(0, undefined)).toBe(StockState.OUT_OF_STOCK);
    });

    it('reports any positive quantity as normal — "low" needs a threshold', () => {
      expect(calculateStockState(1, null)).toBe(StockState.NORMAL);
      expect(calculateStockState(10_000, null)).toBe(StockState.NORMAL);
    });

    it('never reports LOW, at any quantity', () => {
      for (const quantity of [1, 2, 5, 50, 5000]) {
        expect(calculateStockState(quantity, null)).not.toBe(StockState.LOW);
      }
    });
  });

  describe('with a reorder point', () => {
    it('is LOW at the point itself — the boundary is inclusive', () => {
      expect(calculateStockState(5, 5)).toBe(StockState.LOW);
    });

    it('is NORMAL one above the point', () => {
      expect(calculateStockState(6, 5)).toBe(StockState.NORMAL);
    });

    it('is LOW below the point', () => {
      expect(calculateStockState(1, 5)).toBe(StockState.LOW);
    });

    it('prefers OUT_OF_STOCK over LOW at zero', () => {
      expect(calculateStockState(0, 5)).toBe(StockState.OUT_OF_STOCK);
    });
  });

  describe('a reorder point of zero', () => {
    /*
     * Zero is legal and means "only tell me when it is actually empty". It is
     * NOT the same as null: null says nobody has decided, zero says somebody
     * decided the alert should fire only at empty. The states they produce
     * happen to coincide, which is exactly why the distinction has to be tested
     * — it would be easy to collapse them and never notice.
     */
    it('never produces LOW, because nothing positive is at or below zero', () => {
      expect(calculateStockState(1, 0)).toBe(StockState.NORMAL);
      expect(calculateStockState(100, 0)).toBe(StockState.NORMAL);
    });

    it('still produces OUT_OF_STOCK at zero', () => {
      expect(calculateStockState(0, 0)).toBe(StockState.OUT_OF_STOCK);
    });
  });

  describe('quantities the schema should never allow', () => {
    /*
     * A negative quantity is prevented by the write path — `applyDecrease`
     * guards with `quantity: { $gte: n }` in the update FILTER, so a decrement
     * below zero matches nothing and fails. This is a backstop for a value that
     * arrived some other way (a bad migration, a manual edit), and it must not
     * be reported as healthy.
     */
    it('treats a negative quantity as out of stock, not normal', () => {
      expect(calculateStockState(-1, null)).toBe(StockState.OUT_OF_STOCK);
      expect(calculateStockState(-50, 10)).toBe(StockState.OUT_OF_STOCK);
    });
  });
});

describe('suggestedReplenishment', () => {
  it('is the gap up to the target', () => {
    expect(suggestedReplenishment(3, 20)).toBe(17);
  });

  it('is null with no target — a suggestion needs something to suggest', () => {
    expect(suggestedReplenishment(3, null)).toBeNull();
    expect(suggestedReplenishment(3, undefined)).toBeNull();
  });

  it('is zero, never negative, above the target', () => {
    expect(suggestedReplenishment(50, 20)).toBe(0);
  });

  it('is the whole target when the position is empty', () => {
    expect(suggestedReplenishment(0, 20)).toBe(20);
  });
});

describe('shouldNotifyTransition', () => {
  const { NORMAL, LOW, OUT_OF_STOCK } = StockState;

  it('announces NORMAL -> LOW', () => {
    expect(shouldNotifyTransition(NORMAL, LOW)).toBe(true);
  });

  it('announces LOW -> OUT_OF_STOCK', () => {
    expect(shouldNotifyTransition(LOW, OUT_OF_STOCK)).toBe(true);
  });

  it('announces NORMAL -> OUT_OF_STOCK, skipping LOW entirely', () => {
    // A sale of the whole remaining stock crosses both boundaries at once. The
    // one notification it produces is the one that matters.
    expect(shouldNotifyTransition(NORMAL, OUT_OF_STOCK)).toBe(true);
  });

  it('stays silent on OUT_OF_STOCK -> LOW', () => {
    // Documented in `shouldNotifyTransition`: a partial delivery arriving is
    // good news, and "still low" after a top-up is how a channel becomes noise.
    expect(shouldNotifyTransition(OUT_OF_STOCK, LOW)).toBe(false);
  });

  it('stays silent on every recovery', () => {
    expect(shouldNotifyTransition(LOW, NORMAL)).toBe(false);
    expect(shouldNotifyTransition(OUT_OF_STOCK, NORMAL)).toBe(false);
  });

  it('stays silent when nothing changed — THE anti-spam rule', () => {
    // Twenty mutations that leave a position LOW produce twenty calls with
    // from === to, and therefore no notifications at all.
    for (const state of [NORMAL, LOW, OUT_OF_STOCK]) {
      expect(shouldNotifyTransition(state, state)).toBe(false);
    }
  });

  it('covers every ordered pair of states — no transition is undefined', () => {
    const states = [NORMAL, LOW, OUT_OF_STOCK];
    for (const from of states) {
      for (const to of states) {
        expect(typeof shouldNotifyTransition(from, to)).toBe('boolean');
      }
    }
  });
});

describe('MAX_REORDER_VALUE', () => {
  it('matches the maximum quantity a position can hold', async () => {
    // Imported lazily so this file stays free of schema imports at module load.
    const { MAX_INVENTORY_QUANTITY } = await import('./schemas/inventory.schema');

    // A threshold above any storable quantity would make every position
    // permanently LOW — a configuration mistake, not a policy.
    expect(MAX_REORDER_VALUE).toBe(MAX_INVENTORY_QUANTITY);
  });
});
