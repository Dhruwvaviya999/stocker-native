# Sales

Phase 7. Customers, sales orders, fulfilment and returns.

Read [`inventory.md`](./inventory.md) and [`purchasing.md`](./purchasing.md)
first. This module does not move stock — it asks the inventory engine to, inside
its own transaction.

## Two decisions to read before anything else

> **Phase 7 does not reserve inventory at confirmation. Stock is deducted only
> during fulfilment.**

> **Phase 7 does not support partial fulfilment.** A sale ships whole or not at
> all.

Both are deliberate, and both are load-bearing elsewhere in this document.

## Why stock moves at fulfilment, not confirmation

```
DRAFT ──confirm──▶ CONFIRMED ──fulfill──▶ FULFILLED ──return──▶ RETURNED
  │                    │
  └────cancel────▶ CANCELLED ◀───cancel───┘        ✗ not from FULFILLED
```

A draft touches nothing. **Confirming touches nothing either** — it is a
commercial commitment, not a physical one. Stock leaves the shelf when the goods
leave the shelf.

Reserving at confirmation is a real design with real benefits, and it is
deliberately *not* built here. Reservations need their own lifecycle — expiry,
release on cancel, partial release, and a visible split between "on hand" and
"available" — and half of one is worse than none: stock quietly consumed by
orders nobody ever completed.

**Adding reservations later does not require a rewrite.** A `reservations`
collection keyed by `(company, variant, location, sale)` would sit beside
inventory; `CONFIRMED` would create rows and `FULFILLED`/`CANCELLED` would
consume or release them. Nothing in this module's transaction boundary or
idempotency contract would change. What *would* change is the movement-key
derivation — see below.

## The invariant

> **Fulfilment and the inventory update commit atomically, through the Phase 5
> inventory engine.**

One fulfilment changes three things:

| | |
|---|---|
| the **sale** | its status, and the record of what moved |
| the **inventory** | the stock itself |
| the **ledger** | the movements that explain the stock |

All three commit, or none. A sale marked fulfilled whose stock never left — or
stock issued with no sale recording it — is the kind of silent divergence that
only surfaces when somebody counts a shelf.

**Nothing in this module writes an inventory collection.**
`SalesFulfillmentService` opens the transaction and hands its session to
`InventoryWriteService`.

```
SalesFulfillmentService          ← opens the transaction
        ↓ session
InventoryWriteService.issueStockInSession()   /  returnStockInSession()
        ↓
Inventory  +  InventoryMovement
```

## The session-aware inventory API

Phase 6 added `receiveStockInSession`. Phase 7 generalised it rather than
copying it twice:

```ts
private moveStockInSession(session, context, actor, input, type)
  ↳ receiveStockInSession   PURCHASE  (+)
  ↳ issueStockInSession     SALE      (−)
  ↳ returnStockInSession    RETURN    (+)
```

Direction is derived from `MOVEMENT_DIRECTION[type]`, not passed alongside it —
one fact in one place, and `ADJUSTMENT` (direction `0`) is rejected outright
because its sign lives on its quantity and this path would silently do nothing
with it.

All three share `applyIncrease`/`applyDecrease`, `resolveVariant` and
`insertMovement` with the public operations, so the `$gte` guard, the capacity
ceiling, the before/after snapshots and the tenant check cannot drift.

### Retired variants: sell no, return yes

`resolveVariant` refuses inactive variants. `SessionStockInput.allowInactiveVariant`
overrides that, and **only returns set it**.

Refusing a return of a discontinued line would strand a customer holding goods
this company sold them — and would make `RETURNED` unreachable for that sale,
leaving `FULFILLED` as its real terminal state. Taking goods back is not a new
commercial act; it is the undoing of an old one.

Fulfilment keeps the refusal: a discontinued line should not go out. A sale stuck
that way can still be cancelled.

## Customers

Company-scoped. **Names are deliberately NOT unique**, and neither are phone or
email — a supplier list is a short curated set of businesses where a duplicate is
almost always a mistake, but a customer list is an open-ended record of people,
where two Rajesh Kumars and a shared family phone are simply life.

`nameLower` exists for case-insensitive **search and sort**, not uniqueness.

**Never hard-deleted.** `DELETE /customers/:id` deactivates. An inactive customer
cannot be put on a new sale or have one confirmed, but every existing sale still
resolves through them.

**The customer is optional on a sale.** Absent means walk-in, and that absence is
meaningful rather than missing data. Walk-in sales **omit** the field entirely —
never store `null` — so the sparse `(company, customer, createdAt)` index
excludes them.

## Sales orders

### Items are embedded

A sale is read as a unit, fulfilled as a unit, and has no line-level workflow —
no per-line shipment, no per-line cancellation. Embedding makes fulfilment one
document update alongside the stock work.

Each item carries a stable `_id`, which the ledger keys are derived from. The
cost is the usual one: "every sale containing this variant" needs a multikey
index, and per-line workflow would eventually force lines into their own
documents. That migration is mechanical.

Prices are **integer paise**, and each line stores the price the sale was
actually made at — a historical transaction price, never a pointer at the
catalog. A price rise next month must not rewrite what a customer paid last week.

### Status is server-owned

No endpoint accepts a status. `PATCH /sales/:id { status }` does not exist and
must never be added. Status changes only through `/confirm`, `/cancel`,
`/fulfill` and `/return`.

`FULFILLED → CANCELLED` is refused: those goods have gone and their `SALE`
movement is in the ledger. Taking them back is a **return**, which records the
goods coming back rather than pretending they never left.

### Immutability

Items, quantities, prices and the customer freeze once a sale leaves `DRAFT`. The
guard is in the **update filter**, not only in an `if`, so a confirm landing
between the read and the write cannot be silently overwritten. That matters more
than usual here: the fulfilment fingerprint is computed over those very lines.

## Sale numbers

`SO-2026-000214` — unique per company, server-assigned, never editable.

Generated by the shared **`SequenceService`** (`modules/sequences`), which
purchasing also uses. `$inc` on one document is atomic; counting existing sales
and adding one is wrong under concurrency, because two requests counting at the
same instant both get N.

Taken **outside** any transaction, so a failed creation burns a number and leaves
a gap — deliberate, and normal in commercial numbering. Holding the counter
inside the transaction would serialise every concurrent creation on one hot
document, and an abort would roll it back so two callers could be handed the same
number.

## Fulfilment

```
POST /sales/:id/fulfill
{ location, idempotencyKey, notes? }
```

Note what a request does **not** carry: no items, no quantities. What is moving is
already settled by the sale's lines, and accepting a subset would be partial
fulfilment by the back door without any of the accounting that needs.

**One location for the whole sale.** Splitting across shop and godown is a
multi-shipment feature Phase 7 does not have.

### The transaction, in order

1. `assertAvailable()` — refuse with `TRANSACTION_UNAVAILABLE` if the deployment
   cannot make this atomic
2. load the sale, compute the digest
3. **replay check** — before the status check (see below)
4. status check
5. **open the transaction**
6. re-read in-session, re-digest, refuse if the sale moved
7. **claim**: one conditional update sets status *and* the fulfilment record
8. per line, in variant order: `issueStockInSession`
9. **commit**

### Why the replay check precedes the status check

A successful fulfilment moves the sale out of the only state it can be fulfilled
from. So by the time a client retries, a status assertion would reject their own
completed work as an invalid transition — the retry they were told was safe would
look like a mistake.

Asking *"have I already done this?"* before *"am I allowed to do this?"* is what
makes the key mean anything. This was a real bug caught by tests, not a
hypothetical.

### The claim, and why a non-match is not an error

```js
findOneAndUpdate(
  { _id, company, status: { $in: FULFILLABLE }, fulfillment: { $exists: false } },
  { $set: { status: FULFILLED, fulfillment: record } },
)
```

The `$exists: false` clause is what makes the operation **once-only** — status
alone would not, because two requests racing on a `CONFIRMED` sale could both
read it as valid.

**A non-match is not an error by itself.** It means the world moved, and an
in-session re-read decides which way:

| what the re-read finds | answer |
|---|---|
| record exists, **same key + same fingerprint** | **replay** — this caller's own work |
| record exists, same key, different fingerprint | `IDEMPOTENCY_KEY_REUSED` |
| record exists, different key | `SALE_INVALID_STATUS` — somebody else got there |
| no record, wrong status | `SALE_INVALID_STATUS`, naming the current state |

The re-read is safe because nothing *errored* — the update simply found no
document, exactly as `throwReceivingConflict` does in purchasing.

> **This is the correction to the obvious design.** Mirroring Phase 6 and pivoting
> the replay on a duplicate-key error does **not** work here. Phase 6 *inserts* a
> receipt, so two racers create two documents and the loser collides. Phase 7
> *updates* one sale addressed by `_id`: the racers resolve as a WriteConflict and
> then as a non-matching filter, and the unique index is never reached. The only
> way to violate it is one key on two different sales — which is reuse, not a
> replay.

## Idempotency

Every fulfilment and return requires an `idempotencyKey`.

- **Scope** is the company. Two tenants may use the same key.
- The contract is the **`requestFingerprint`**: a sha256 over the operation, the
  sale, the location, and the sale's **sorted** `(line, quantity)` pairs.
- The **operation is part of the digest**, so a fulfil and a return of the same
  sale to the same location never digest identically.
- `notes` is excluded — a human remark, not part of what the event did.

`findReplay` searches **by key across sales**, not within the one being acted on.
A key reused on a different sale must be reported as reuse; searching only this
sale would miss it and let the unique index raise a raw duplicate-key error.

It also checks the **other** operation's field: fulfilment and returns keep
separate indexes, so nothing at the database level would stop one key meaning
both, and the caller would get two silent successes for what they think is one
operation.

Five concurrent identical requests all return 200: one applies, four replay.
Four concurrent requests with **different** keys are four different intents, so
one wins and three are told the sale is already fulfilled.

### Movement keys are derived PER LINE

```
sof_<saleId>_<lineId>    fulfilment, type SALE
sor_<saleId>_<lineId>    return,     type RETURN
```

Every line of a fulfilment writes a movement of type `SALE`, and the ledger's
unique index is `(company, idempotencyKey, type)` — so one key shared across
lines makes the **second line of every multi-line sale** violate it. Phase 6
proved this empirically against a real replica set.

Derived from the **sale** id, which is safe **only because a sale is fulfilled at
most once**. That coupling is load-bearing:

> **If partial fulfilment is ever added, these keys must gain a per-fulfilment
> component**, or the second shipment will collide with the first.

`sof_` and `sor_` are **reserved namespaces**; `StockOperationDto` rejects client
keys starting with them, alongside Phase 6's `rcpt_`.

## Returns

```
POST /sales/:id/return
{ location, idempotencyKey, notes? }
```

`FULFILLED → RETURNED`, whole sale only. Line-level partial returns are a future
enhancement — a returns engine needs per-line quantities, partial states and a
reconciliation story, and Phase 7 deliberately does not start one.

The return location may **differ** from the fulfilment location — goods often come
back to a different door. Both locations are stored, on their own records, so the
movement is always explicable.

Movements are `type: RETURN`, `referenceType: SALE`, `referenceId: saleId`.

`RETURNED` is terminal: no further fulfilment, no second return, no cancellation,
no edit.

## Concurrency

Stock safety is the Phase 5 guarantee, unchanged: the `$gte` guard lives in the
update's own filter, so the database decides. Two sales racing for 10 units and
wanting 7 and 6 — one succeeds, one gets `INSUFFICIENT_STOCK`, and the position
never goes negative.

Lines are issued in **variant order**, so two concurrent sales sharing variants
acquire inventory documents in the same sequence — the same reason lock ordering
is conventional anywhere else. It turns a possible mutual abort into one clean
wait.

A multi-line shortage names the failing line. The engine can only say "Only 4
available at Shop"; on a five-line sale that is almost useless, so the service
adds the sale item, variant and required quantity to `details`.

## Permissions

| | STAFF | MANAGER | ADMIN |
|---|:---:|:---:|:---:|
| `customer:read` `customer:create` `customer:update` | ✓ | ✓ | ✓ |
| `customer:delete` | | | ✓ |
| `sale:read` `sale:history` | ✓ | ✓ | ✓ |
| `sale:create` `sale:update` `sale:confirm` | ✓ | ✓ | ✓ |
| `sale:fulfill` | ✓ | ✓ | ✓ |
| `sale:cancel` `sale:return` | | ✓ | ✓ |

**STAFF owns a sale end to end** — write it, confirm it, hand the goods over.
That is consistent with `inventory:stock_out`, which STAFF already holds:
fulfilling a sale *is* selling.

What STAFF cannot do is **undo** one. Cancelling a committed sale, or taking goods
back, reverses something the business told a customer.

Note the contrast with `purchase:receive`, which STAFF does **not** hold.
Receiving settles a *supplier's* document — deciding that what arrived matches
what was ordered. Selling is the shop floor's own work.

**SUPER_ADMIN gets none of these.**

## Tenant isolation

Every customer and sale is company-owned. Every lookup is
`findOne({ _id, company })` — the company is in the **filter**, never compared
after loading.

A resource in another company answers **NOT_FOUND**, never "forbidden".

`GET /customers/:id/sales` resolves the customer through a company-scoped lookup
**first**. Without that, an unknown or foreign id would fall through to a filter
returning nothing — which reads as "this customer has bought nothing" rather than
"no such customer", and a malformed id that failed to cast could drop the clause
entirely and return every sale in the company.

## Endpoints

```
POST   /customers                    customer:create
GET    /customers                    customer:read
GET    /customers/:id                customer:read
GET    /customers/:id/sales          customer:read + sale:read
PATCH  /customers/:id                customer:update
PATCH  /customers/:id/status         customer:update
DELETE /customers/:id                customer:delete   (deactivates)

GET    /sales                        sale:read
GET    /sales/:id                    sale:read
POST   /sales                        sale:create       (always DRAFT)
PATCH  /sales/:id                    sale:update       (DRAFT only)
POST   /sales/:id/confirm            sale:confirm      (no stock moves)
POST   /sales/:id/cancel             sale:cancel
POST   /sales/:id/fulfill            sale:fulfill      (moves stock)
POST   /sales/:id/return             sale:return       (moves stock)
```

Action endpoints answer **200**, not 201 — nothing is created, and a fulfilment
may be a replay that moved nothing.

## Indexes

`autoIndex: false` in production. After deploying:

```bash
pnpm --filter @stocker/api sync:indexes
```

| Collection | Index | Serves |
|---|---|---|
| `customers` | `{company, nameLower}` | the list and name search, in name order. **Not unique** |
| | `{company, phone}` *sparse* | "who is this number?" |
| | `{company, email}` *sparse* | lookup by email |
| | `{company, isActive, nameLower}` | the customer picker on the sale form |
| `sales` | `{company, salesOrderNumber}` **unique** | identity; search by number |
| | `{company, fulfillment.idempotencyKey}` **unique, partial** | fulfilment idempotency |
| | `{company, returnRecord.idempotencyKey}` **unique, partial** | return idempotency |
| | `{company, status, createdAt}` | the list filtered by status |
| | `{company, createdAt}` | the default list |
| | `{company, customer, createdAt}` *sparse* | a customer's purchase history |
| | `{company, orderDate}` | sorting by commercial date |
| | `{company, items.variant}` | "which sales have this variant?" |

The two idempotency indexes filter on `{ $type: 'string' }`, **not**
`{ $exists: true }`: an explicitly-null key satisfies `$exists`, and two of those
would then collide. Same trap the catalog's barcode index avoids. Verified
empirically — unfulfilled sales coexist freely, duplicates are rejected on both
insert and update.

## Development seed

```bash
pnpm --filter @stocker/api seed:sales -- <company-code>
```

Creates customers and one sale in every status, fulfilling and returning some
through the real service so the stock and the ledger match. **Refuses to run** if
the company already has customers or sales.

Requires a transaction-capable MongoDB.

## Known limitations

- **No reservations.** Confirmed sales do not hold stock, so two confirmed sales
  can both expect the last unit and only one can be fulfilled.
- **No partial fulfilment.** All lines or none.
- **No partial returns.** The whole sale, or nothing.
- **No amendments.** A confirmed sale cannot be edited; cancel and re-raise.
- **No payments, invoices, tax or discounts.** A sale is an inventory and
  commercial order only.
- **Customer-name search caps at 500 matches** before feeding the sales query.
- **Duplicate customers are not detected.** Names are intentionally non-unique,
  so the same person entered twice becomes two histories. A soft duplicate check
  on phone would be the natural fix.
- **A sale is not idempotent to create.** Only fulfilment and returns are. A
  retried create makes a second draft, which a person can cancel — unlike stock,
  which cannot be un-moved.

## Guidance for future phases

- Call `InventoryWriteService`; never write `inventory` or `inventory_movements`
  directly. To participate in your own transaction, use the `*InSession` methods
  and pass your session.
- Status is derived and set in the same transaction that changes the quantities.
- A fulfilment record is immutable. Correct with a return or an adjustment.
- Timestamps are server-assigned and UTC. A device clock is never authoritative.
- New operations get their own permission, in the central matrix.
