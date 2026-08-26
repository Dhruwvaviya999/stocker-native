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

Useful for running the test suite when the main deployment is standalone:

```bash
mongod --replSet rstest --port 27018 --bind_ip 127.0.0.1 \
       --dbpath /tmp/rs-data --logpath /tmp/rs-log/mongod.log --fork
# then initiate as above, against 127.0.0.1:27018
```

The inventory test suite defaults to
`mongodb://127.0.0.1:27018/stocker_test_inventory?replicaSet=rstest` and honours
`INVENTORY_TEST_MONGODB_URI`. It **refuses to run** without transactions rather
than passing a suite that can only assert refusals.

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
| `RETURN` | goods back in | reference supplied by Phase 7 |

Manual operations reuse `PURCHASE` / `SALE` rather than inventing
`MANUAL_IN` / `MANUAL_OUT`. Stock arriving is a purchase whether a purchase order
exists yet or not, and the alternative would leave Phase 6 with two types
meaning the same thing. **`referenceType` / `referenceId` are what distinguish a
document-raised movement from a hand-entered one** — their absence is meaningful.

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
for. The index settles the case where two concurrent requests both pass that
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
GET  /inventory/movements                        inventory:history
GET  /inventory/variants/:variantId/positions    inventory:read
GET  /inventory/:id                              inventory:read

POST /inventory/stock-in       inventory:stock_in
POST /inventory/stock-out      inventory:stock_out
POST /inventory/adjustments    inventory:adjust
POST /inventory/transfers      inventory:transfer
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
| | `{company, location}` | the location filter |
| | `{company, variant}` | "where is this variant?" |
| | `{company, updatedAt}` | default list order |
| | `{company, quantity}` | quantity sort, in/out-of-stock filter |
| | `{company, stockState, updatedAt}` | the low-stock screen and the dashboard counts (Phase 12) |
| | `{company, location, stockState, updatedAt}` | the same, narrowed to one location |
| `inventory_movements` | `{company, idempotencyKey, type}` **unique** | idempotency race guard |
| | `{company, createdAt}` | default history feed |
| | `{company, variant, createdAt}` | one variant's history (detail screen) |
| | `{company, location, createdAt}` | "what happened at the Shop?" |
| | `{company, type, createdAt}` | filter history by cause |
| | `{company, performedBy, createdAt}` | "what did this person do?" — where an audit starts |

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
pnpm --filter @stocker/api seed:inventory -- <company-slug>
```

Stocks the company's existing variants at both locations through the real
service, so the seeded data and its ledger are exactly what the API would have
produced. **Refuses to run** if the company already has inventory.

Requires a transaction-capable MongoDB, like every other mutation.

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
