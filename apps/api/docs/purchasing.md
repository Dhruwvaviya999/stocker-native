# Purchasing

Phase 6. Suppliers, purchase orders, and receiving goods into stock.

Read [`inventory.md`](./inventory.md) first. This module does not move stock —
it asks the inventory engine to, inside its own transaction.

## The invariant

> **Purchase receiving and the inventory update commit atomically, through the
> Phase 5 inventory engine.**

One receive changes four things:

| | |
|---|---|
| the **receipt** | what physically arrived |
| the **order** | received counts, and therefore its status |
| the **inventory** | the stock itself |
| the **ledger** | the movements that explain the stock |

All four commit, or none do. An order marked received whose stock never moved —
or stock that moved with no order recording it — is the kind of silent
divergence that only surfaces when somebody counts a shelf.

**Nothing in this module writes an inventory collection.** `PurchaseReceivingService`
opens the transaction and hands its session to `InventoryWriteService`. Phase 7's
sales module must depend on inventory the same way.

```
PurchaseReceivingService          ← opens the transaction
        ↓ session
InventoryWriteService.receiveStockInSession()
        ↓
Inventory  +  InventoryMovement
```

## The session-aware inventory API

Phase 5's operations each open their own transaction. Phase 6 needed them to
join one, so `TransactionService.run` gained an option:

```ts
run(work, { session })   // join the caller's transaction
run(work)                // open one (Phase 5 behaviour, unchanged)
```

When a session is passed the work runs on it directly. MongoDB has no nested
transactions, and a second session would defeat the point by giving the inner
work its own commit boundary.

Two consequences are load-bearing:

- **No retry on the joined path.** A write conflict discards the *whole*
  transaction, so retrying an inner fragment would re-run part of a unit of work
  whose earlier writes have already been thrown away. The outermost `run`
  retries.
- **No catching on the joined path.** An error aborts the caller's transaction,
  which is exactly right: a receipt whose stock movement failed must not commit.

`InventoryWriteService.receiveStockInSession` reuses the *same* private helpers
as the public `receiveStock` — `resolveVariant`, `applyIncrease`,
`insertMovement`. **There is no second copy of the stock logic**, so the capacity
ceiling, the upsert-on-first-stock behaviour, the before/after snapshots and the
tenant check cannot drift apart.

Every helper reachable from it takes the session. A read that escapes the
session sees a different snapshot from the write it is guarding.

## Suppliers

Company-scoped, unique on `(company, nameLower)`. Two tenants may both buy from
"ABC Footwear"; names are never globally unique.

`contacts[]` is embedded and deliberately thin — nothing references a contact,
nobody searches across suppliers by one, and an order is placed with a *business*
rather than a person. This is a purchasing system, not a CRM.

**Never hard-deleted.** `DELETE /suppliers/:id` deactivates. A supplier named on
a two-year-old order has to keep resolving or that order becomes unreadable.

- An **inactive** supplier cannot take a **new** order, and cannot be submitted
  against — checked again at submit, because a draft may sit for days.
- Existing orders keep resolving through it.

## Purchase orders

### Items are embedded

Not a separate collection. Receiving increments received quantities and
re-derives the status from **all** lines — embedding makes that one document, so
the quantities and the status they imply update in a single write and cannot
disagree. A separate collection would spread one logical change across N+1
documents inside a transaction that already reaches into the inventory engine.

Bounded at **200 lines** (~40 KB), far from MongoDB's 16 MB ceiling.

**The cost, stated plainly:** "every order containing this variant" needs a
multikey index (`{company, items.variant}`) rather than a plain lookup, and if
amendments or per-line workflow ever arrive, lines may need to become their own
documents. That migration is mechanical — each embedded item already carries its
own `_id`.

Each item stores the **variant id** and nothing else from the catalog. Not the
SKU, not the article number: Phase 4 made variants their own collection precisely
so there would be one durable handle, and a SKU is editable — an order recording
one would silently start describing something else the day somebody fixed a typo.

`remainingQuantity` is **computed**, never stored. A third number can disagree
with the two it derives from.

### Status is a state machine

```
DRAFT ──submit──▶ PENDING ──receive──▶ PARTIAL ──receive──▶ RECEIVED
  │                  │                         │
  └──cancel──▶ CANCELLED ◀──cancel─────────────┘  ✗ not allowed
```

| State | Meaning |
|---|---|
| `DRAFT` | Being written. The **only** editable state. |
| `PENDING` | Placed with the supplier. Commercially locked. |
| `PARTIAL` | Some arrived, some outstanding. **Derived.** |
| `RECEIVED` | All arrived. Terminal. **Derived.** |
| `CANCELLED` | Abandoned. Terminal. |

**No client can write a status.** There is no `PATCH /purchase-orders/:id
{ status }` and there must never be. Status changes only as a *consequence* of
`/submit`, `/cancel` or `/receive`. If a client could declare `RECEIVED`, the
word would stop being evidence that anything arrived.

`PARTIAL → CANCELLED` is **refused**. Some of those goods are on a
shelf and their movements are in the ledger; marking the order cancelled would
claim they never came. Short-closing the outstanding part is a real workflow, but
a different one, and Phase 6 does not implement it rather than pretending this
one covers it.

### Immutability after submit

`supplier`, `items`, `orderedQuantity` and `unitPurchasePricePaise` are frozen
once the order leaves `DRAFT`. The guard is in the **update filter**, not only in
an `if`, so a submit landing between the read and the write cannot be silently
overwritten. Amendments are deliberately not implemented.

### Totals

`subtotalPaise` is stored but **only ever written by the server**, recomputed
from the items on every mutation that can change them. Stored so the list screen
can show an order's value without loading every line.

Derived from `orderedQuantity`, not from what was received: a short delivery does
not retrospectively change what was agreed.

No GST, discounts, shipping or payment terms. Those are later phases.

## Purchase order numbers

`PO-2026-000124` — unique per company, assigned by the server, never editable.

Generated from an **atomic per-company counter**:

```js
findOneAndUpdate(
  { _id: `${companyId}:po:${year}` },
  { $inc: { seq: 1 } },
  { upsert: true, returnDocument: 'after' },
)
```

> `$inc` on one document is atomic. **Counting existing orders and adding one is
> wrong** — two requests counting at the same instant both get N and both write
> N+1. That is the normal outcome of two people pressing the button together, not
> a rare race.

Taken **outside** any transaction and **after** validation. A number is therefore
burned if the insert then fails, leaving gaps — deliberate, and normal in
purchasing systems. Holding the counter inside the order's transaction would
serialise every concurrent creation on one hot document to buy contiguity nobody
needs.

Keyed by the year of the **order date**, so a back-dated order gets a matching
number. `(company, purchaseOrderNumber)` unique is the backstop.

## Receiving

```
POST /purchase-orders/:id/receive
{ location, lines: [{ purchaseOrderItem, quantity }], idempotencyKey, notes? }
```

Note what a line **does not** carry: no variant, no price. Both are already
settled by the order line it points at. Accepting them would let a caller receive
one product against another's line, or rewrite the agreed cost at the moment
stock enters the ledger. The server reads both from the stored order.

**One receipt targets one location.** A delivery split between shop and godown is
two receipts, which keeps every movement's destination unambiguous and avoids a
per-line allocation UI.

### The transaction, in order

1. `assertAvailable()` — refuse with `TRANSACTION_UNAVAILABLE` if the deployment
   cannot make this atomic
2. fingerprint the request; check for a replay **before** opening anything
3. mint the receipt id, line ids and movement ids
4. **open the transaction**
5. load the order in-session, scoped to the company, assert a receivable status
6. resolve each requested line against the **stored** order item
7. **insert the receipt first** — its unique key aborts a duplicate before any
   stock moves
8. per line: conditional `$inc` on `receivedQuantity`, then
   `receiveStockInSession`
9. re-read in-session, derive the status from all lines, store it
10. **commit**

### Why the receipt goes in first

Its unique `(company, idempotencyKey)` index is what makes a retry safe, so
writing it before any stock work means a duplicate delivery aborts having moved
nothing.

**The duplicate is not caught inside the transaction.** A write error dooms a
MongoDB transaction — the session cannot be used to read afterwards. It
propagates out of `run` and is handled outside, where a fresh read is legal.

### Over-receiving is impossible, not merely unlikely

The guard is in the update's **own filter**, exactly as the stock guard is in
Phase 5:

```js
updateOne(
  { _id, company,
    status: { $in: RECEIVABLE },
    items: { $elemMatch: { _id: lineId, receivedQuantity: { $lte: ordered - qty } } } },
  { $inc: { 'items.$[line].receivedQuantity': qty } },
  { arrayFilters: [{ 'line._id': lineId }] },
)
```

The database decides. Checked on **`matchedCount`**, and a miss triggers a
re-read to say *why* — the line filled up, or the order left a receivable state.

Per line, not one batched write: a single `arrayFilters` update covering every
line could not tell which line's guard failed.

Verified, not assumed: ten simultaneous requests for 3 against 10 ordered leave
exactly 9 received, 9 in stock and 3 movements.

## Idempotency

Every receive requires an `idempotencyKey`. A mobile client retries on timeouts,
on backgrounding, and when somebody taps twice; without a key each retry is
another delivery.

- **Scope** is the company. Two tenants may use the same key.
- The contract is the **`requestFingerprint`** — a sha256 over the semantic
  inputs: order, location, and the **sorted** `(line, quantity)` pairs. Sorted, so
  a retry that reordered its array still replays.
- Same key + same fingerprint → **replay**. Nothing applied.
- Same key + different fingerprint → **`IDEMPOTENCY_KEY_REUSED`** (409).
- `notes` is **excluded** — a human remark, not part of what the delivery did.

A replay returns the **receipt as recorded** plus the **current** order and
stock, flagged `replayed: true`. A client that has just retried needs to know
what is true now.

Five concurrent identical requests all return 200: one applies, four replay.

### Movement keys are derived PER LINE

```
rcpt_<receiptId>_<lineId>
```

**This is not a detail.** Every line of a receipt writes a movement of type
`PURCHASE`, and the ledger's unique index is `(company, idempotencyKey, type)` —
so one key shared across lines makes the **second line of every multi-line
delivery** violate it. A transfer gets away with one key only because its two
entries have *different* types.

Verified empirically against a real replica set before the design was settled.

Derived from the **receipt** id, not the order's: one order is received many
times by design, and a key derived from the order would make the second delivery
look like a replay of the first.

`rcpt_` is a **reserved namespace**. `StockOperationDto` rejects a client key
starting with it, so a caller of `/inventory/stock-in` cannot collide with — or
forge — a receipt's movement key.

## Transaction unavailability

Same rule as Phase 5. Every receive is refused with `TRANSACTION_UNAVAILABLE`
(503) on a standalone `mongod`. **Reads keep working** — losing atomicity must
not blind anyone to their own orders. There is no compensating fallback; see
[`inventory.md`](./inventory.md#why-it-is-a-hard-requirement-not-a-preference).

## The audit trail

A receipt answers: **who, when, against which order, which variants, how many, at
which location, at what price, what note, and which inventory operation.**

The last one is a stored `movement` id per line — a durable link, not a
reconstruction by timestamp. The movement's own `referenceId` points at the
**order**, which cannot distinguish one delivery from another.

Receipts are **immutable**. No update, no delete. A receipt entered wrongly is
corrected by an inventory adjustment, which is itself recorded; rewriting it
would leave stock on the shelf that the paperwork no longer explains.

## Cost capture

`InventoryMovement.unitCostPaise` records what one unit cost when it arrived. A
**snapshot**, never recomputed.

Receiving **does not** write back to the product's `basePurchasePricePaise`. The
catalog default is a starting point for the next order; the purchase order stays
the historical commercial source.

No weighted-average, FIFO or LIFO. The ledger now holds quantity, unit cost, date
and reference, which is what a future valuation would need — that is the extent
of the preparation, and no cost accounting should be inferred from the field's
presence.

## Permissions

| | STAFF | MANAGER | ADMIN |
|---|:---:|:---:|:---:|
| `supplier:read` | ✓ | ✓ | ✓ |
| `supplier:create` `supplier:update` | | ✓ | ✓ |
| `supplier:delete` | | | ✓ |
| `purchase:read` `purchase:history` | ✓ | ✓ | ✓ |
| `purchase:create` `purchase:update` | | ✓ | ✓ |
| `purchase:submit` `purchase:cancel` | | ✓ | ✓ |
| `purchase:receive` | | ✓ | ✓ |

**Receiving requires `purchase:receive`, not `inventory:stock_in`.** That is the
one place the purchasing module's authority to call the inventory engine is
granted.

STAFF holds `inventory:stock_in` but **not** `purchase:receive`, and the
asymmetry is intentional: booking loose stock in by hand is shop-floor work,
recorded as exactly that. Receiving a purchase order also settles a commercial
document — it decides that what the supplier sent matches what was ordered, and
closes the order. That is a supervisory judgement.

**SUPER_ADMIN gets none of these.** `SUPER_ADMIN_COMPANY_PERMISSIONS` remains
`company:read` + `company:manage_users`; a platform operator has no business
reading a tenant's commercial data.

## Tenant isolation

Every supplier, order, receipt and counter is company-owned. Every lookup is
`findOne({ _id, company })` — the company is in the **filter**, never compared
after loading. A load-then-check is one forgotten `if` away from a cross-tenant
write, and receiving is the write that moves stock.

A resource in another company answers **NOT_FOUND**, never "forbidden":
distinguishing them would confirm another tenant holds that id.

A receiving line id that is not on the resolved order answers
`PURCHASE_ITEM_NOT_FOUND` — the order was already scoped, so a foreign line id is
simply not on it, and the response says nothing about whether it exists elsewhere.

## Endpoints

```
POST   /suppliers                         supplier:create
GET    /suppliers                         supplier:read
GET    /suppliers/:id                     supplier:read
PATCH  /suppliers/:id                     supplier:update
PATCH  /suppliers/:id/status              supplier:update
DELETE /suppliers/:id                     supplier:delete   (deactivates)

GET    /purchase-orders                   purchase:read
GET    /purchase-orders/:id               purchase:read
GET    /purchase-orders/:id/receipts      purchase:history
POST   /purchase-orders                   purchase:create   (always DRAFT)
PATCH  /purchase-orders/:id               purchase:update   (DRAFT only)
POST   /purchase-orders/:id/submit        purchase:submit
POST   /purchase-orders/:id/cancel        purchase:cancel
POST   /purchase-orders/:id/receive       purchase:receive
```

Action endpoints answer **200**, not 201 — nothing is created, and a receive may
be a replay that created nothing.

## Indexes

`autoIndex: false` in production. After deploying:

```bash
pnpm --filter @stocker/api sync:indexes
```

| Collection | Index | Serves |
|---|---|---|
| `suppliers` | `{company, nameLower}` **unique** | the uniqueness rule; exact-name lookup |
| | `{company, isActive, name}` | the supplier picker |
| `purchase_orders` | `{company, purchaseOrderNumber}` **unique** | identity; search by number |
| | `{company, status, createdAt}` | the list filtered by status |
| | `{company, createdAt}` | the default list |
| | `{company, supplier, createdAt}` | a supplier's order history |
| | `{company, orderDate}` | sorting/filtering by commercial date |
| | `{company, expectedDate}` *sparse* | "what is due?" — most orders never carry one |
| | `{company, items.variant}` | "which orders have this variant?" — pays for embedding |
| `purchase_receipts` | `{company, idempotencyKey}` **unique** | the idempotency guard |
| | `{company, purchaseOrder, createdAt}` | the receiving history |
| | `{company, createdAt}` | a company-wide arrivals feed |
| | `{company, receivedBy, createdAt}` | "what did this person receive?" |
| `inventory_movements` | `{company, referenceType, referenceId, createdAt}` | "what arrived against this order?" — added by Phase 6 |
| `sequence_counters` | `_id` only | the `_id` **is** the key; no second index to maintain |

## Development seed

```bash
pnpm --filter @stocker/api seed:purchasing -- <company-code>
```

Creates suppliers and a spread of orders across every status, receiving some of
them through the real service so the stock and the ledger match. **Refuses to
run** if the company already has suppliers or orders.

Requires a transaction-capable MongoDB, like every receive.

## Known limitations

- **No amendments.** A `PENDING` order cannot be edited. Cancel and re-raise.
- **No short-close.** A `PARTIAL` order cannot be cancelled, so an
  order the supplier never completes stays open.
- **No over-receiving policy.** Strict by design; a tolerance would need an
  explicit per-company setting.
- **Order creation is not idempotent.** Only receiving is. A retried create makes
  a second draft, which a person can cancel — unlike stock, which cannot be
  un-moved. Worth adding if clients prove unreliable.
- **Supplier-name search caps at 500 matches** before feeding the order query.
  Past that the right shape is an aggregation with a `$lookup`.
- **Receipt notes are not per line.** One note per delivery.

## Guidance for future phases

- Call `InventoryWriteService`; never write `inventory` or `inventory_movements`
  directly. To participate in your own transaction, use `receiveStockInSession`
  and pass your session — or add a sibling for the operation you need, reusing
  the same private helpers.
- Status is derived from quantities, in the same transaction that changes them.
- A receipt is immutable. Correct with an inventory adjustment.
- Timestamps are server-assigned and UTC. A device clock is never authoritative.
- New operations get their own permission, in the central matrix.

## Purchase returns

Received goods sent back to the supplier against a purchase order.

```
POST /api/v1/purchase-orders/:id/returns     purchase:return   (ADMIN, MANAGER)
GET  /api/v1/purchase-orders/:id/returns     purchase:history
```

Body: `{ location, lines: [{ purchaseOrderItem, quantity }], idempotencyKey, reason? }`.

- Only on a `PARTIAL` or `RECEIVED` order (`PURCHASE_RETURN_NOT_ALLOWED` otherwise).
- Per line, at most `receivedQuantity - returnedQuantity`
  (`PURCHASE_RETURN_EXCEEDS_RECEIVED`). The limit is in the update's filter, so two
  concurrent returns cannot both use the same headroom.
- The chosen location must hold the stock (`INSUFFICIENT_STOCK`, the inventory engine's guard).
- One transaction writes the `purchase_returns` document, a `PURCHASE_RETURN` movement per
  line (`referenceType: PURCHASE_ORDER`), the stock decrease and each line's
  `returnedQuantity`. Idempotent per key, like receiving.
- The order's status does not change, and neither does the pending quantity
  (`ordered - received`). `returnedQuantity` is a separate counter; the returnable quantity
  (`received - returned`) is computed on read.
- Audited as `PURCHASE_RETURNED` after commit.
