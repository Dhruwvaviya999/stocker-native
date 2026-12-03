# Inventory engine

Phase 5. Stock quantities, stock movements, and the rules that keep them
honest.

Read [`tenancy.md`](./tenancy.md) and [`catalog.md`](./catalog.md) first. Every
record here is company-owned, and the catalog owns product identity.

Phase 12 added a **reorder policy and a persisted stock state** to the inventory
position, derived by the same atomic update that changes the quantity. That half
is documented in [`notifications.md`](./notifications.md); this file covers what
it changed here.

## Transaction requirements — READ THIS FIRST

> **Every stock mutation requires a transaction-capable MongoDB. On a standalone
> `mongod`, all of them are refused with `TRANSACTION_UNAVAILABLE`.**

Reads are unaffected — losing transactions must not blind anyone to their own
stock.

### Why it is a hard requirement, not a preference

A transfer moves two inventory rows and writes two ledger entries. Four writes
that must all land or none: a source decremented without its destination
credited is stock that has silently ceased to exist, and nothing would notice
until somebody counted the shelf.

The tempting alternative — perform the writes one at a time and reverse the
first if the second fails — is **worse**, which is why it is not implemented:

- the compensating write can itself fail, leaving exactly the partial state it
  was meant to prevent
- the window is invisible to everything except a physical count
- a refusal is recoverable; a phantom quantity is not

`TransactionService` probes the deployment once at startup and logs the result.
A standalone deployment logs an **error**, because every mutation will refuse
until it is fixed and the failure would otherwise look like an application bug.

### Local setup

MongoDB supports transactions on a replica set or a sharded cluster. A
**single-node replica set** is the normal local answer: same data, same port,
same dbPath.

Docker (simplest): `docker compose up -d --wait` from the repo root runs a
single-node set named `rs0` and initiates it automatically. Use
`MONGODB_URI=mongodb://127.0.0.1:27017/stocker?replicaSet=rs0`.

Windows, converting an existing service (**as administrator**):

```powershell
$cfg = "C:\Program Files\MongoDB\Server\8.3\bin\mongod.cfg"
Copy-Item $cfg "$cfg.backup" -Force

# Add to mongod.cfg (replacing the commented-out #replication: line):
#   replication:
#     replSetName: rs0

Restart-Service MongoDB
```

Then initiate the set once. With `mongosh`:

```bash
mongosh --eval "rs.initiate({_id:'rs0', members:[{_id:0, host:'127.0.0.1:27017'}]})"
```

Without `mongosh`, from the repo (the driver is already a dependency):

```bash
node -e "const m=require('mongoose');(async()=>{const c=await m.createConnection('mongodb://127.0.0.1:27017/admin?directConnection=true').asPromise();await c.db.admin().command({replSetInitiate:{_id:'rs0',members:[{_id:0,host:'127.0.0.1:27017'}]}});await c.close();})()"
```

`MONGODB_URI` needs no change for a single-node set on the default port.

### A throwaway replica set, without touching your service

The transactional e2e suites (inventory, inventory operations, purchasing,
sales, notifications, reports, audit) default to
`mongodb://127.0.0.1:27018/stocker_test_<suite>?replicaSet=rstest`. Docker
provides exactly that set, with its data in tmpfs:

```bash
docker compose --profile test up -d --wait
```

Without Docker:

```bash
mongod --replSet rstest --port 27018 --bind_ip 127.0.0.1 \
       --dbpath /tmp/rs-data --logpath /tmp/rs-log/mongod.log --fork
# then initiate as above, with _id 'rstest' and host '127.0.0.1:27018'
```

Each suite honours its own override (`INVENTORY_TEST_MONGODB_URI`,
`PURCHASING_TEST_MONGODB_URI`, ...). The inventory suite **refuses to run**
without transactions rather than passing a suite that can only assert
refusals. The non-transactional suites (auth, catalog, barcode, companies) use
`127.0.0.1:27017`, the dev set.

Production: any replica set or sharded cluster. Atlas qualifies by default.

## The two collections

```
inventory              CURRENT state    "how many do we have?"
inventory_movements    HISTORY          "how did it get that way?"
```

Neither is derived from the other at read time.

- Current stock lives **directly** on `inventory`. Summing a growing ledger on
  every request is how an inventory screen becomes unusable.
- The ledger is **append-only**. `inventoryBefore` / `inventoryAfter` are
  snapshots of the moment, never recomputed.

`InventoryQueryService.computeQuantityFromLedger` exists so a test can assert
the two agree. It is internal, has no endpoint, and is **not** how stock is read.

### Inventory

| Field | Notes |
|---|---|
| `company` | tenant |
| `variant` | catalog identity; the catalog owns the rest |
| `location` | `SHOP` \| `GODOWN` |
| `quantity` | non-negative integer, max 10,000,000 |

**Unique on `(company, variant, location)`.** Load-bearing: it is what makes two
concurrent first-time stock-ins collapse into one row incrementing twice, rather
than two rows each holding half the stock.

Rows are **created on demand** by the first movement into a place. There is no
provisioning step, and a variant with no rows simply has no stock anywhere.

### InventoryMovement

Answers, for any change ever made: **who, what, how much, where, when, why,
before, after, reference.**

`quantity` is **signed only for `ADJUSTMENT`**, where the sign is the meaning.
Every other type carries a positive quantity and takes direction from `type`, so
reading the ledger never requires knowing which convention a row used.

`location` is always set — on a transfer the OUT leg carries the source and the
IN leg the destination, with `counterpartLocation` pointing at the other end. So
"everything that happened at the Shop" is one indexed query.

## Locations: an enum, not a collection

`SHOP` and `GODOWN`, as an enum. A collection would buy naming, addresses and
per-location settings; Phase 5 needs none of them, and would pay a lookup, a
uniqueness rule and a foreign key on every row for nothing.

**Adding a location is a one-line change with no migration**, because rows are
created on demand — a new member simply has no rows until something is put
there. That is what makes the enum safe to start with rather than a corner to be
painted into.

**Promote it to a collection when** locations become per-company (one shop has
three store rooms, another has none), or when a location needs attributes. The
migration is mechanical: stored values become slugs of the new documents,
because every reference is already a single scalar.

## Movement types

| Type | Phase 5 | Later |
|---|---|---|
| `PURCHASE` | manual stock-in | raised by a Phase 6 purchase receipt |
| `SALE` | manual stock-out | raised by a Phase 7 sale |
| `TRANSFER_OUT` | transfer, source leg | — |
| `TRANSFER_IN` | transfer, destination leg | — |
| `ADJUSTMENT` | physical-count correction | — |
| `SALES_RETURN` | manual return (goods back in from a customer) | raised by a sale return (`referenceType: SALE`) |
| `PURCHASE_RETURN` | — | goods sent back to a supplier against a PO (decreases stock) |

Manual operations reuse `PURCHASE` / `SALE` rather than inventing
`MANUAL_IN` / `MANUAL_OUT`. Stock arriving is a purchase whether a purchase order
exists yet or not, and the alternative would leave Phase 6 with two types
meaning the same thing. **`referenceType` / `referenceId` are what distinguish a
document-raised movement from a hand-entered one**: a movement raised by a purchase
or a sale carries `PURCHASE_ORDER` or `SALE`. Hand-driven work carries no reference,
except transfers, whose legs carry their transfer record (`TRANSFER`) — so "manual"
is "not `PURCHASE_ORDER` or `SALE`", not "no `referenceType`".

The generic `RETURN` type was split into `SALES_RETURN` (+) and `PURCHASE_RETURN` (−).
Existing databases: `pnpm --filter @stocker/api migrate:movement-types`.

## Concurrency

> **Stock is never read, tested, then written.**

A decrease is a single conditional update whose filter carries the guard:

```ts
findOneAndUpdate(
  { company, variant, location, quantity: { $gte: n } },
  { $inc: { quantity: -n } },
)
```

`null` means "not enough". Two people selling the last five units cannot both
succeed — one update matches, the other does not. The database decides, so no
interleaving produces a negative quantity.

`TransactionService.run` retries write conflicts (bounded, 5 attempts). A
conflict here is the system **working as designed** under contention, not an
error: the filter is re-evaluated on each attempt, so a retry can legitimately
end in `INSUFFICIENT_STOCK`. That is the right answer.

Stock is **never clamped** to zero. Shipping four when five were asked for would
hide a real shortage.

Verified, not assumed: the suite fires ten simultaneous requests for 3 units
against a position holding 10 and asserts exactly three succeed and one unit
remains.

## Idempotency

Every mutation requires an `idempotencyKey` — **required, not optional**. A
mobile client retries on timeouts, on backgrounding, and when a user taps twice;
without a key each retry is another stock movement. Optional would mean the safe
path is the one you have to remember.

### Semantics

- **Scope** is the company. Two tenants may use the same key independently.
- The contract is the **`requestFingerprint`**: a sha256 of the operation's
  semantic inputs (operation, variant, quantity/physical count, locations).
- Same key + **same** fingerprint → **replay**. Nothing is applied; the original
  ledger entries are returned with `replayed: true`.
- Same key + **different** fingerprint → **`IDEMPOTENCY_KEY_REUSED`** (409).
- `reason` is **excluded** from the fingerprint. It is a human note, not part of
  what the operation does, so a retry with tidied-up wording still replays.

### The index

```
{ company: 1, idempotencyKey: 1, type: 1 }  unique
```

`type` is included because **one operation can write two entries** — a transfer's
OUT and IN legs share a key, and a unique index without `type` would reject the
second leg of every transfer.

This does not weaken the contract. The index is only a **race guard**; the
fingerprint check runs first and catches reuse whatever operation it was reused
for. It reads the ledger and the transfer records: a multi-line transfer's legs
carry derived `trf_` keys, not the client's, so its record is what holds the key,
and stock-in, stock-out, returns and adjustments refuse a key a transfer record
holds. The index settles the case where two concurrent requests both pass that
check because neither can see the other: one insert wins, the loser catches the
duplicate, re-reads, and either replays or reports the conflict.

### What a replay returns

The **original movements** plus the **current** inventory, flagged
`replayed: true`. A client that has just retried needs to know what is true now;
handing back a historical quantity labelled as current would be worse than
saying plainly that this was a replay.

## Negative stock policy

> **Normal operations never produce negative stock.**

`stock-out` and the source leg of a `transfer` refuse with `INSUFFICIENT_STOCK`
(409), carrying the available quantity in `details` so a UI can say "only 4
available at Shop".

An `ADJUSTMENT` may be negative — that is its purpose — but its **target** is
validated as non-negative, so a count cannot drive a position below zero either.

## Permissions

Added to the central matrix in
[`authz/permissions.ts`](../src/modules/authz/permissions.ts).

| | STAFF | MANAGER | ADMIN |
|---|:---:|:---:|:---:|
| `inventory:read` `inventory:history` | ✓ | ✓ | ✓ |
| `inventory:stock_in` `inventory:stock_out` | ✓ | ✓ | ✓ |
| `inventory:adjust` `inventory:transfer` `inventory:return` | | ✓ | ✓ |
| `inventory:reorder_settings` | | ✓ | ✓ |

Read authority is split too: `inventory:read` sees quantities and states,
`inventory:history` sees the ledger — including **who** moved what. Narrowing a
history route to one position does not lower the bar; `GET /inventory/:id/movements`
requires `inventory:history` exactly as the company-wide feed does.

Split by **operation**, not a single `inventory:write`. Booking goods in and
selling them out is the job. Correcting the count to whatever a person says it
is, or moving stock between locations, is a supervisory act — and the two should
not be grantable together by accident.

`inventory:reorder_settings` (Phase 12) is separate from `inventory:adjust`
though both are supervisory, because they are wrong in different ways: an
adjustment falsifies the **count**, a reorder policy falsifies the **alarm**. Set
every threshold to zero and the system goes quiet while the shelves empty, and
nothing in the ledger records that anybody did it. Reading the low-stock screen
needs only `inventory:read` — acting on alerts is everybody's job, deciding when
one fires is not.

**SUPER_ADMIN gets none of these.** `SUPER_ADMIN_COMPANY_PERMISSIONS` covers
`company:read` and `company:manage_users` only; a platform operator has no
business moving a tenant's stock.

## Endpoints

```
GET  /inventory                                  inventory:read
GET  /inventory/:id/movements                    inventory:history
GET  /inventory/movements                        inventory:history
GET  /inventory/variants/:variantId/positions    inventory:read
GET  /inventory/transfers                        inventory:history
GET  /inventory/transfers/:transferId            inventory:history
GET  /inventory/:id                              inventory:read

POST /inventory/stock-in       inventory:stock_in
POST /inventory/stock-out      inventory:stock_out
POST /inventory/adjustments    inventory:adjust
POST /inventory/opening-stock  inventory:adjust
POST /inventory/transfers      inventory:transfer
POST /inventory/transfers/batch  inventory:transfer
POST /inventory/returns        inventory:return
```

**There is no `PATCH /inventory/:id`, and there must never be.** A client can say
"twelve units arrived"; it cannot say "the quantity is now 500". If a quantity
could be assigned directly there would be changes with no cause recorded, and
the ledger would have gaps nobody could explain.

**There is no `PATCH` or `DELETE` on a movement.** A mistake is corrected by
recording a further operation, so the correction is itself part of the history.

Mutations answer **200**, not 201 — a stock operation is a change to a position
that already conceptually exists, and may be a replay that created nothing.

### Adjustments take a target, not a delta

```json
{ "variant": "...", "location": "SHOP", "physicalQuantity": 17,
  "expectedQuantity": 20, "reason": "Physical count", "idempotencyKey": "..." }
```

"The shelf holds 17" is a statement a person can verify by looking. "Subtract 3"
is arithmetic they have already done against a number that may have moved since.
The server computes the delta from the count and the quantity it finds, so a sale
landing between the count and the confirmation cannot turn a correct count into a
wrong adjustment.

`expectedQuantity` is an optional compare-and-set on the figure the counter was
*shown* — not a concurrency guard (the transaction is that) but a guard on the
human's premise. Mismatch → `INVENTORY_CONFLICT`.

**A zero delta is recorded, not discarded.** "Counted, and it matched" is
evidence the count happened; dropping it would make a verified shelf
indistinguishable from one nobody checked.

## Integration contract for Phase 6 / 7

Purchases and sales must call `InventoryWriteService`. **Do not touch the
collections, and do not reimplement stock arithmetic.**

```ts
receiveStock(context, actor, dto)   // goods in            -> PURCHASE
issueStock(context, actor, dto)     // goods out           -> SALE
returnStock(context, actor, dto)    // goods back in       -> RETURN
adjustStock(context, actor, dto)    // correct to a count  -> ADJUSTMENT
transferStock(context, actor, dto)  // move locations      -> TRANSFER_OUT + IN
```

Each takes a verified `CompanyContext` and the authenticated `AuthUser`, returns
**documents** (not wire views), and gives you atomicity, the negative-stock
guard, idempotency and the ledger entry for free.

To attribute a movement to a document, populate `referenceType` / `referenceId`.
That will need a small extension to the DTOs — a purchase receipt should pass its
own id rather than a client-supplied key alone. Add
`{ company, referenceType, referenceId }` to the movement indexes at the same
time; it is deliberately absent now because nothing populates those fields yet.

## Indexes

`autoIndex: false` in production, so **these are not created there
automatically**. After deploying:

```bash
pnpm --filter @stocker/api sync:indexes
```

| Collection | Index | Serves |
|---|---|---|
| `inventory` | `{company, variant, location}` **unique** | the integrity rule; the upsert every mutation performs |
| | `{company, location, updatedAt:-1, _id:-1}` | the location filter, in list order |
| | `{company, variant, updatedAt:-1, _id:-1}` | "where is this variant?" AND the list narrowed by search, category or brand |
| | `{company, updatedAt:-1, _id:-1}` | default list order |
| | `{company, quantity, _id}` | quantity sort, in/out-of-stock filter |
| | `{company, stockState, updatedAt:-1, _id:-1}` | the low-stock screen and the dashboard counts (Phase 12) |
| | `{company, stockState, quantity, _id}` | the low-stock screen's own order — emptiest first (Phase 13) |
| | `{company, location, stockState, updatedAt:-1, _id:-1}` | the same, narrowed to one location |
| `inventory_movements` | `{company, idempotencyKey, type}` **unique** | idempotency race guard; also the transfer grouping key |
| | `{company, createdAt:-1, _id:-1}` | default history feed |
| | `{company, variant, createdAt:-1, _id:-1}` | one variant's history |
| | `{company, variant, location, createdAt:-1, _id:-1}` | ONE POSITION's history — `GET /inventory/:id/movements` (Phase 13) |
| | `{company, location, createdAt:-1, _id:-1}` | "what happened at the Shop?" |
| | `{company, type, createdAt:-1, _id:-1}` | filter history by cause |
| | `{company, performedBy, createdAt:-1, _id:-1}` | "what did this person do?" — where an audit starts |

### Every sort index ends in `_id`, and that is not decoration

Every sort this module issues carries `_id` as a tiebreaker, so a paginated list
cannot show one row twice and skip another when two rows share a timestamp. That
tiebreaker has to be IN THE INDEX or it defeats it: MongoDB serves a sort from an
index only when the index covers the whole sort key, and `_id` is not implied.

Phase 13's performance check found every list in this module doing a blocking
in-memory sort of the whole matching set on **every page**. Measured on 5,000
positions and 20,000 movements:

| Query | Before | After |
| --- | --- | --- |
| inventory list, newest first | `SORT <- FETCH <- IXSCAN`, 5,002 keys, 45ms | `LIMIT <- FETCH <- IXSCAN`, 20 keys, <1ms |
| inventory, emptiest first | 5,002 keys, 39ms | 20 keys, 1ms |
| movement feed | 20,006 keys, 92ms | 20 keys, 3ms |
| one position's history | 20,006 keys, 96ms | 20 keys, 1ms |

Nothing was failing. The answers were correct and, at development scale, fast.
The cost grows linearly — and a blocking sort is capped at 32MB, so a large
enough company would eventually see these queries **fail outright** rather than
merely slow down.

Each index is declared in the direction of its default sort. The opposite
direction is the exact inverse of the whole key, which MongoDB serves by
scanning the same index backwards, so one index covers both.

`inventory-operations.e2e.spec.ts` asserts the plans: no `SORT` stage, no
`COLLSCAN`, and at most forty keys examined for twenty rows. That is the test
that would have caught this.

### The one the first sweep missed

`search`, `category`, `brand` and `product` never reach this module as
themselves. They are resolved against the CATALOG first and arrive as
`variant: { $in: [...] }` — a shape the original plan tests did not cover,
because they only asked for lists with no catalog filter. `{company, variant}`
stopped before the sort key, so that one path kept sorting in memory after every
other list had been fixed.

Extending it to `{company, variant, updatedAt:-1, _id:-1}` lets MongoDB explode a
bounded `$in` into one scan per variant and merge them in order — a `SORT_MERGE`,
which is not a blocking sort:

| Scope | Before | After |
| --- | --- | --- |
| 30 variants | `SORT`, 61 keys, **60 documents fetched** | `SORT_MERGE`, 43 keys, 20 fetched |
| 200 variants | `IXSCAN` on `updatedAt`, 296 keys, **296 fetched** | `SORT_MERGE`, 219 keys, 20 fetched |

Past roughly two hundred values MongoDB stops exploding the `$in` and scans
`{company, updatedAt, _id}` instead, filtering as it goes — still no blocking
sort. The scope is capped at `MAX_RESOLVED_VARIANTS` regardless.

That index is not new. `{company, variant}` was a prefix of the unique
`{company, variant, location}` above it and served nothing that index did not;
extending it costs two keys and removes a redundancy.

### What is deliberately still allowed to sort

A catalog scope AND a quantity sort together — `?search=x&sort=quantity_asc`, or
the low-stock screen with a search term — can still sort in memory. MongoDB
cannot merge on `quantity` while honouring the state filter from the same index,
so on a small scope it reads the matches and sorts them.

The reason that is acceptable is the BOUND, not the plan: what it sorts is the
resolved variant scope, capped at `MAX_RESOLVED_VARIANTS` and independent of how
large the collection grows. Past a few hundred values the planner switches to the
quantity index and stops sorting at all, so the expensive middle does not exist.
The e2e suite asserts that ceiling rather than pretending the sort is absent.

### Pagination

Offset pagination — `skip`/`limit` — so page N costs N × limit index keys to
reach. Measured on 20,000 movements: page 1 is 20 keys, page 751 is 15,020 and
110ms. That is inherent to offset paging rather than a defect in these indexes,
and fixing it means a keyset cursor, which is a different API. The exact `total`
in every page envelope has the same shape of cost: counting 5,000 positions
examines 5,000 index keys.

## Search

Inventory holds **no text**. Article number and name live on the product, SKU and
barcode on the variant — duplicating them here would create a second place for
them to be wrong.

So a search or a brand/category filter resolves against the **catalog** first,
and its answer feeds the inventory query as an `$in`.

**Known ceiling:** that array is capped at 2000 variant ids. Past that the right
shape is an aggregation that `$lookup`s the catalog and filters server-side; it
is not built now because it complicates the paired count query for a scale this
application has not reached.

Search terms are regex-escaped, sorts are enums resolved through an allowlist,
and `limit` is capped at 100. See
[`common/query-safety.ts`](../src/common/query-safety.ts).

## Development seed

```bash
pnpm --filter @stocker/api seed:inventory -- <company-code>
```

Stocks the company's existing variants at both locations through the real
service, so the seeded data and its ledger are exactly what the API would have
produced. **Refuses to run** if the company already has inventory.

Requires a transaction-capable MongoDB, like every other mutation.

## Transfer semantics

A transfer is **one operation with two ledger entries**, and both halves of that
sentence matter.

Two entries, because each position's history has to explain its own quantity: a
single row could not sit in both, and the `inventoryBefore -> inventoryAfter`
chain at the Godown would have a hole where the stock arrived from. The
transaction guarantees all four writes land or none.

One operation, because that is what a person did. Both legs carry:

| Field | Source leg | Destination leg |
| --- | --- | --- |
| `type` | `TRANSFER_OUT` | `TRANSFER_IN` |
| `location` | source | destination |
| `counterpartLocation` | destination | source |
| `idempotencyKey` | **the same on both** | **the same on both** |

### The idempotency key is the grouping key

The ledger's unique index is `(company, idempotencyKey, type)`. One key plus two
distinct types is exactly two rows — a third leg under one key is impossible —
so the pair is precisely representable without a second ledger or a field
invented to join them.

The mobile client groups on it (`transfer-grouping.ts`) and renders one row
reading `Transfer · 5 · Shop → Godown` with both running balances. **The
underlying movements are untouched.** Anybody reconciling still sees two
entries, because two things happened to two positions.

A feed that contains only ONE leg — a page boundary, or a position-scoped
history where the partner belongs to the other position — renders that leg
alone. It is a true entry, and `counterpartLocation` still names where the stock
went. Hiding it until a partner that will never arrive would put a hole in an
audit trail.

### Transfer records

Every transfer also writes a **record** in `stock_transfers`, in the same transaction
as its legs: `transferNumber` (`TR-2026-000012`), from, to, `lines[]` (variant,
quantity, the two movement ids), `totalQuantity`, reason, who, when. Every leg carries
`referenceType: TRANSFER` and `referenceId` = the record's id. The ledger is still
the source of truth for quantities; the record is what a person quotes.

- `POST /inventory/transfers` moves one variant: a one-line transfer.
- `POST /inventory/transfers/batch` moves several:
  `{ fromLocation, toLocation, lines: [{ variant, quantity }], reason?, idempotencyKey }`,
  1 to 100 lines, each variant once (`400 VALIDATION_ERROR` otherwise; ids compare
  case-insensitively). **All lines land or none do.** A short line is
  `409 INSUFFICIENT_STOCK` with `line <index>` and `variant <id>` added to the usual
  constraints — on every batch, one line included. `POST /inventory/transfers` keeps
  its original constraints (no `line`).
- The record is written FIRST in the transaction; its unique `{company, idempotencyKey}`
  is the replay guarantee for the whole transfer (`requestFingerprint` refuses a reused key
  with a different body). A one-line transfer's legs carry the request's key, as before;
  a multi-line transfer's legs carry `trf_<transferId>_<line>` (a reserved prefix), one key
  per line, because the ledger allows one OUT and one IN per key.
- Both answer the usual mutation result plus `transfer` (the record); positions are per
  line, source first. A replay returns the same record. `transfer` is `null` only when
  replaying a transfer made before records existed; those old transfers have no record
  and no reference, and are not backfilled.
- `GET /inventory/transfers?variant=&page=&limit=` lists records newest first (`variant`
  matches any line);
  `GET /inventory/transfers/:transferId` reads one (`404 NOT_FOUND` across companies).
- Numbers come from `SequenceService` (`stock-transfer`, per company per year),
  allocated outside the transaction. A transfer refused by the stock guard can leave
  a gap; an early availability check refuses the common case before a number is spent.
- Unique indexes: `{company, transferNumber}`, `{company, idempotencyKey}`. Audited once
  per transfer (`INVENTORY_TRANSFER`), however many lines.
- The recent-activity feed still shows transfers (its manual-movement filter accepts
  `referenceType` absent or `TRANSFER`).

### Opening stock

Stock that was on the shelves before the company started using the app, entered
once per position without a supplier.

- `POST /inventory/opening-stock`:
  `{ lines: [{ variant, location, quantity }], note?, idempotencyKey }`, 1 to 200 lines,
  each `(variant, location)` once (`400 VALIDATION_ERROR` otherwise), quantity at least 1.
- **Only positions that have never existed.** A position with any history is refused
  with `409 INVENTORY_CONFLICT`, constraints `line <index>`, `variant <id>`,
  `location <L>`, `current <n>`. Correcting a known position is an adjustment.
- Each line is an `ADJUSTMENT` from 0 to the count, reason `Opening stock` (or
  `Opening stock: <note>`). A count, not a purchase: purchase reports read receipts and
  never see it, and every position still reconciles with its own movements.
- **All lines land or none do**, in one transaction. The first line's movement carries
  the client's key; the others carry `opn_<hash>_<line>` (a reserved prefix), so a retry
  replays and the key stays spent for every other operation.
- Same permission as an adjustment (`inventory:adjust`: MANAGER and ADMIN). Audited once
  (`INVENTORY_ADJUSTMENT`, `metadata.openingStock: true`). Answers the usual mutation
  result, one position and one movement per line, in line order.

### Refusals

| Case | Result |
| --- | --- |
| source == destination | `400 SAME_LOCATION_TRANSFER` |
| more than the source holds | `409 INSUFFICIENT_STOCK`, with `requested` / `available` / `location` |
| retried with the same key and payload | replayed; `replayed: true`, no new movements |
| same key, different payload | `409`; the fingerprint does not match |

The client checks source ≠ destination before submitting. **The server checks
again**, and the server's check is the one that counts.

## Adjustment semantics

An adjustment is **a counted quantity, not a delta**. The client sends
`physicalQuantity` — what is actually on the shelf — and the server computes the
difference from whatever it finds inside the transaction. A sale landing between
the count and the confirmation therefore cannot turn a correct count into a
wrong adjustment.

A zero delta is recorded, not discarded. "Counted, and it matched" is evidence
the shelf was checked, which is exactly what an audit wants; dropping it would
make a verified shelf indistinguishable from an ignored one.

### Compare-and-set on the human's premise

`expectedQuantity` is optional and, when present, is the figure the counter was
LOOKING AT. If the stored quantity has moved since, the whole thing is refused
with `409 INVENTORY_CONFLICT` — and the refusal carries the figures:

```
details: [{ field: 'physicalQuantity',
            constraints: ['expected 24', 'current 20', 'counted 22', 'location SHOP'] }]
```

All three are needed. `expected` alone says the premise moved; `current` says
what it moved to; `counted` is still perfectly good and would otherwise be lost.
With all three the client renders a review — what you were shown, what it is
now, what you counted — and the person decides in place instead of walking back
to the shelf.

**There is no "apply anyway".** Overwriting a newer quantity with a count taken
before it is the exact silent data loss the guard exists to prevent. Reloading
re-seeds the form against the current figure, and re-submitting is then an
informed act. The idempotency key is NOT regenerated on a conflict: a 409 is
decided before any write, so the key is unspent and a genuine retry stays safe.

## Movement history

Three ways in, all paginated, all sorted newest-first by default:

| Route | Scope | Reconciles? |
| --- | --- | --- |
| `GET /inventory/movements` | the whole company, filterable | no — interleaves locations |
| `GET /inventory/movements?variant=` | one variant, both locations | no |
| `GET /inventory/:id/movements` | **one position** | **yes** |

Only the last one reconciles: replay its entries oldest-first and
`inventoryBefore -> inventoryAfter` chains from zero to exactly the quantity
shown above them. That is asserted in `inventory-operations.e2e.spec.ts`.

Its variant and location come from the position id in the URL and **cannot be
widened by a query parameter** — a `?location=` naming somewhere else is
ignored, not honoured. The id is also what gets authorised, so a position in
another company 404s before any movement is read.

Filters: movement type, location, actor, reference, and a date range
(`from` / `to`, ISO-8601). An inverted range is refused rather than returning an
empty page, because an empty page reads as "nothing happened" instead of "you
asked for a window that runs backwards".

Timestamps are stored in UTC and rendered in the device's timezone by the
client. The mobile date presets — Today / 7 days / 30 days — resolve "today" to
**local** midnight, so a counter in India is not told their morning belongs to
yesterday.

## Actor information

Every movement carries `performedBy`, and every history route publishes it as
`{ id, name }`. This is not a future enhancement — it is modelled, indexed
(`{company, performedBy, createdAt, _id}`), and it is where an investigation
starts.

`requestFingerprint` is never published.

## Offline behaviour

**Stock mutations are never queued on the device.** When the app knows a request
cannot arrive, the submit button says so and refuses the tap rather than
accepting one it would have to disown. Reads fall back to the persisted
company-scoped cache and say plainly that they are showing saved data.

The worst outcome this rules out: *tap Stock Out → app says success → there was
no network → stock never changed*.

A transport failure that MIGHT have reached the server is reported as unknown,
not as failure. Retrying is safe because the operation holds its idempotency key
across attempts — it is generated once, when the form opens, and is not
regenerated on retry or on a refused submission.

## Stock state (Phase 12)

Every position carries a derived `stockState` — `NORMAL`, `LOW` or
`OUT_OF_STOCK` — alongside `previousStockState` and a `stateVersion` that only
moves when the state does. All three are written by an **aggregation-pipeline
update**, in the same operation as the quantity change, so the pair a caller
reads back is a real transition rather than two reads stitched together.

Three consequences worth knowing before touching `inventory-write.service.ts`:

- Every write site uses `incrementQuantityPipeline` / `setQuantityPipeline` from
  [`stock-state.pipeline.ts`](../src/modules/inventory/stock-state.pipeline.ts),
  and **Mongoose 9 requires `updatePipeline: true`** on each call. Without it the
  driver rejects the array outright.
- `applyDecrease` still carries `quantity: { $gte: n }` in the update **filter**.
  The pipeline changed how the new value is computed, not what guards it.
- The rule itself lives in one place,
  [`stock-state.ts`](../src/modules/inventory/stock-state.ts), and its MongoDB
  translation is held to it by a parity test. Do not write a fourth
  `quantity <= reorderPoint` anywhere.

Alerting on those transitions is [`notifications.md`](./notifications.md).

## Guidance for future phases

- Call the five service methods; never write `inventory` or
  `inventory_movements` directly.
- Never add a quantity field to the catalog. Never add a text field to inventory.
- A movement is immutable. Correct with another operation.
- Timestamps are server-assigned and UTC. A device clock is never authoritative.
- New operations get their own permission, in the central matrix.
- Never recompute stock state. Read `stockState`; the server derived it inside
  the update that changed the quantity, and that value is what the alerting
  decided from.
- Work that must run **after** a stock mutation commits — and must never be able
  to fail it — belongs in `TransactionService.onCommitted`, not in the
  transaction body.
