/**
 * The audit vocabulary that crosses the wire, asserted against literal strings.
 *
 * ==================== WHY THIS FILE EXISTS ====================
 * Phase 12 shipped `stockState` as `z.enum(['normal', 'low', 'out_of_stock'])`
 * while the server had always sent `NORMAL` / `LOW` / `OUT_OF_STOCK`. Every real
 * response failed to parse, and nothing caught it: every screen suite mocks its
 * feature's own `api` module, so the Zod schemas were never handed a payload,
 * and the fixtures were written in the same wrong vocabulary as the code.
 *
 * Phase 14 introduces forty-five new enum members across two enums. This is the
 * file that stops the same defect happening at four times the scale.
 *
 * ==================== HOW IT STAYS HONEST ====================
 * Every literal below is copied from the SERVER's enum definitions, not derived
 * from the client's own types. A test that imported `AuditAction` and asserted
 * the schema accepts it would pass whatever the schema said — the exact
 * tautology that let Phase 12 through.
 *
 * The payloads go through the REAL transport functions rather than a schema
 * this file picked, so each endpoint's own schema is what is under test.
 *
 * When a server enum gains a member, this file fails until somebody copies the
 * new string across. That is the point.
 * =============================================================
 */

jest.mock('@/lib/api', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/lib/api'),
  apiGet: jest.fn(),
}));

import { apiGet } from '@/lib/api';

import { fetchAuditLog, fetchAuditLogs } from './api';
import {
  AUDIT_ACTION_LABEL,
  AUDIT_TARGET_LABEL,
  auditActionSchema,
  auditActorTypeSchema,
  auditLogSchema,
  auditTargetTypeSchema,
  EMPTY_AUDIT_FILTERS,
} from './types';

const mockGet = apiGet as jest.MockedFunction<typeof apiGet>;

/*
 * From `apps/api/src/modules/audit/enums/audit-action.enum.ts`.
 */
const SERVER_ACTIONS = [
  'COMPANY_CREATED',
  'COMPANY_UPDATED',
  'MEMBER_ADDED',
  'MEMBER_ROLE_CHANGED',
  'MEMBER_DEACTIVATED',
  'MEMBER_REACTIVATED',
  'MEMBER_PASSWORD_RESET',
  'MEMBER_REMOVED',
  'CATEGORY_CREATED',
  'CATEGORY_UPDATED',
  'CATEGORY_DEACTIVATED',
  'CATEGORY_REACTIVATED',
  'BRAND_CREATED',
  'BRAND_UPDATED',
  'BRAND_DEACTIVATED',
  'BRAND_REACTIVATED',
  'PRODUCT_CREATED',
  'PRODUCT_UPDATED',
  'PRODUCT_DEACTIVATED',
  'PRODUCT_REACTIVATED',
  'VARIANT_CREATED',
  'VARIANT_UPDATED',
  'VARIANT_DEACTIVATED',
  'VARIANT_REACTIVATED',
  'INVENTORY_STOCK_IN',
  'INVENTORY_STOCK_OUT',
  'INVENTORY_TRANSFER',
  'INVENTORY_ADJUSTMENT',
  'INVENTORY_RETURN',
  'INVENTORY_SALES_RETURN',
  'INVENTORY_PURCHASE_RETURN',
  'INVENTORY_REORDER_SETTINGS_UPDATED',
  'SUPPLIER_CREATED',
  'SUPPLIER_UPDATED',
  'SUPPLIER_DEACTIVATED',
  'SUPPLIER_REACTIVATED',
  'PURCHASE_CREATED',
  'PURCHASE_SUBMITTED',
  'PURCHASE_CANCELLED',
  'PURCHASE_RECEIVED',
  'PURCHASE_RETURNED',
  'CUSTOMER_CREATED',
  'CUSTOMER_UPDATED',
  'CUSTOMER_DEACTIVATED',
  'CUSTOMER_REACTIVATED',
  'SALE_CREATED',
  'SALE_CONFIRMED',
  'SALE_CANCELLED',
  'SALE_FULFILLED',
  'SALE_RETURNED',
] as const;

/*
 * From `apps/api/src/modules/audit/enums/audit-target.enum.ts`.
 */
const SERVER_TARGET_TYPES = [
  'COMPANY',
  'MEMBERSHIP',
  'CATEGORY',
  'BRAND',
  'PRODUCT',
  'VARIANT',
  'INVENTORY',
  'SUPPLIER',
  'PURCHASE_ORDER',
  'CUSTOMER',
  'SALE',
] as const;

const SERVER_ACTOR_TYPES = ['USER', 'SYSTEM'] as const;

/** From `apps/api/src/modules/companies/enums/company-role.enum.ts`. */
const SERVER_ROLES = ['ADMIN', 'MANAGER', 'STAFF'] as const;

/**
 * One record exactly as the API writes it.
 *
 * The enum fields are plain `string`, so a wrong value is a RUNTIME failure
 * rather than a compile error — a fixture typed as `AuditAction` could not
 * express the payload this file exists to reject.
 */
function serverRecord(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: '68af1a2b3c4d5e6f70819300',
    action: 'SALE_FULFILLED',
    summary: 'Fulfilled sale SO-2026-000143 at SHOP',
    actor: {
      id: '68af1a2b3c4d5e6f70819001',
      name: 'Priya',
      role: 'MANAGER',
      type: 'USER',
    },
    targetType: 'SALE',
    targetId: '68af1a2b3c4d5e6f70819200',
    requestId: 'a1b2c3d4e5f60718',
    metadata: { salesOrderNumber: 'SO-2026-000143', location: 'SHOP', unitCount: 3 },
    createdAt: '2026-08-27T07:05:14.379Z',
    ...overrides,
  };
}

function serverPage(items: unknown[]): unknown {
  return {
    items,
    meta: { page: 1, limit: 20, total: items.length, totalPages: 1, hasMore: false },
  };
}

const LIST_QUERY = { ...EMPTY_AUDIT_FILTERS, page: 1, limit: 20, from: null };

describe('the action vocabulary', () => {
  it.each(SERVER_ACTIONS)('accepts %s, exactly as the server sends it', (value) => {
    expect(auditActionSchema.parse(value)).toBe(value);
  });

  it('accepts every server action and no more', () => {
    // Both directions. A member missing here would fail a real response; a
    // member here that the server does not have would offer a filter chip that
    // can never match anything.
    expect([...auditActionSchema.options].sort()).toEqual([...SERVER_ACTIONS].sort());
  });

  it('rejects a lowercase spelling', () => {
    // The Phase 12 defect, in the shape it would take here.
    for (const wrong of ['sale_fulfilled', 'Sale_Fulfilled', 'saleFulfilled']) {
      expect(auditActionSchema.safeParse(wrong).success).toBe(false);
    }
  });

  it('rejects an action the server cannot produce', () => {
    for (const wrong of ['DROP_TABLE', 'AUTH_LOGIN', '', 'SALE']) {
      expect(auditActionSchema.safeParse(wrong).success).toBe(false);
    }
  });

  it('has a label for every action', () => {
    for (const action of SERVER_ACTIONS) {
      expect(AUDIT_ACTION_LABEL[action]).toBeTruthy();
    }
  });
});

describe('the target vocabulary', () => {
  it.each(SERVER_TARGET_TYPES)('accepts %s', (value) => {
    expect(auditTargetTypeSchema.parse(value)).toBe(value);
  });

  it('accepts every server target type and no more', () => {
    expect([...auditTargetTypeSchema.options].sort()).toEqual([...SERVER_TARGET_TYPES].sort());
  });

  it('has a label for every target type', () => {
    for (const target of SERVER_TARGET_TYPES) {
      expect(AUDIT_TARGET_LABEL[target]).toBeTruthy();
    }
  });
});

describe('the actor vocabulary', () => {
  it.each(SERVER_ACTOR_TYPES)('accepts %s', (value) => {
    expect(auditActorTypeSchema.parse(value)).toBe(value);
  });
});

describe('every endpoint parses what the server actually sends', () => {
  it('GET /audit-logs', async () => {
    mockGet.mockResolvedValueOnce(serverPage([serverRecord()]));

    const page = await fetchAuditLogs(LIST_QUERY);

    expect(page.items[0]?.action).toBe('SALE_FULFILLED');
    expect(page.items[0]?.actor.name).toBe('Priya');
    expect(page.items[0]?.actor.role).toBe('MANAGER');
    expect(page.meta.total).toBe(1);
  });

  it('GET /audit-logs/:id', async () => {
    mockGet.mockResolvedValueOnce(serverRecord());

    const log = await fetchAuditLog('68af1a2b3c4d5e6f70819300');

    expect(log.targetType).toBe('SALE');
    expect(log.requestId).toBe('a1b2c3d4e5f60718');
    expect(log.metadata).toEqual({
      salesOrderNumber: 'SO-2026-000143',
      location: 'SHOP',
      unitCount: 3,
    });
  });

  it.each(SERVER_ACTIONS)('parses a page whose only record is %s', async (action) => {
    // Every action, through the real page schema. One endpoint proving it
    // parses one action proves nothing about the other forty-four.
    mockGet.mockResolvedValueOnce(serverPage([serverRecord({ action })]));

    const page = await fetchAuditLogs(LIST_QUERY);

    expect(page.items[0]?.action).toBe(action);
  });

  it.each(SERVER_ROLES)('parses an actor whose role is %s', async (role) => {
    mockGet.mockResolvedValueOnce(
      serverPage([serverRecord({ actor: { id: 'u1', name: 'X', role, type: 'USER' } })]),
    );

    const page = await fetchAuditLogs(LIST_QUERY);
    expect(page.items[0]?.actor.role).toBe(role);
  });

  it('parses a SYSTEM event, which has no actor', async () => {
    /*
     * The shape the seed scripts write: nobody was authenticated, so the actor
     * id and name are null and the type says why. The client must render this
     * as "System" rather than as a blank, which is `auditActorLabel`'s job —
     * this is the parse that has to succeed first.
     */
    mockGet.mockResolvedValueOnce(
      serverPage([
        serverRecord({
          action: 'PRODUCT_CREATED',
          actor: { id: null, name: null, role: null, type: 'SYSTEM' },
        }),
      ]),
    );

    const page = await fetchAuditLogs(LIST_QUERY);

    expect(page.items[0]?.actor.type).toBe('SYSTEM');
    expect(page.items[0]?.actor.id).toBeNull();
    expect(page.items[0]?.actor.name).toBeNull();
  });

  it('parses a record with no metadata, no target and no request id', async () => {
    // All three are nullable on the server. A record written outside a request
    // has no `requestId`; one whose target was deleted still has a `targetId`,
    // but a future action might not.
    mockGet.mockResolvedValueOnce(
      serverPage([serverRecord({ metadata: null, targetId: null, requestId: null })]),
    );

    const page = await fetchAuditLogs(LIST_QUERY);

    expect(page.items[0]?.metadata).toBeNull();
    expect(page.items[0]?.targetId).toBeNull();
    expect(page.items[0]?.requestId).toBeNull();
  });

  it('parses metadata whose values are mixed scalars and arrays', async () => {
    mockGet.mockResolvedValueOnce(
      serverRecord({
        action: 'PRODUCT_UPDATED',
        metadata: {
          changed: ['baseSellingPricePaise', 'description'],
          articleNo: 'AIR-1024',
          alertsEnabled: false,
          delta: -3,
        },
      }),
    );

    const log = await fetchAuditLog('x');

    expect(log.metadata?.['changed']).toEqual(['baseSellingPricePaise', 'description']);
    expect(log.metadata?.['alertsEnabled']).toBe(false);
    expect(log.metadata?.['delta']).toBe(-3);
  });
});

describe('a payload the client should refuse', () => {
  it('refuses an unknown action rather than rendering it as a fact', async () => {
    /*
     * A CLOSED enum, deliberately, unlike the notification reference type which
     * is open. An audit record whose action is unknown cannot be rendered
     * honestly — there is no label, no icon and no way to say what happened —
     * and "Unknown event" in an audit trail looks like a fact rather than a
     * gap. Failing the parse surfaces it as an error, which is the truth.
     */
    mockGet.mockResolvedValueOnce(serverPage([serverRecord({ action: 'SOMETHING_NEW' })]));

    await expect(fetchAuditLogs(LIST_QUERY)).rejects.toThrow();
  });

  it('refuses a record with no summary', async () => {
    const { summary, ...withoutSummary } = serverRecord() as Record<string, unknown>;
    void summary;

    mockGet.mockResolvedValueOnce(serverPage([withoutSummary]));

    await expect(fetchAuditLogs(LIST_QUERY)).rejects.toThrow();
  });

  it('refuses an actor block that is missing its type', async () => {
    mockGet.mockResolvedValueOnce(
      serverPage([serverRecord({ actor: { id: 'u1', name: 'X', role: null } })]),
    );

    await expect(fetchAuditLogs(LIST_QUERY)).rejects.toThrow();
  });
});

describe('the whole record, as the server actually sends one', () => {
  it('parses', () => {
    const parsed = auditLogSchema.parse(serverRecord());

    expect(parsed.action).toBe('SALE_FULFILLED');
    expect(parsed.summary).toBe('Fulfilled sale SO-2026-000143 at SHOP');
    expect(parsed.createdAt).toBe('2026-08-27T07:05:14.379Z');
  });
});
