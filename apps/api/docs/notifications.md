# Low stock, reorder policy and notifications

Phase 12. When the system decides a shelf is running out, who it tells, and why
it does not tell them twice.

Read [`inventory.md`](./inventory.md) first — the stock state this phase adds
lives on the inventory position and is derived by the same atomic update that
changes the quantity.

## The one rule that shapes everything

> **A notification is raised by a CHANGE OF STATE, never by a state.**

A position sitting below its reorder point through twenty sales produces one
notification, not twenty. That is the difference between an alert channel people
read and one they mute — and a muted alert channel is worse than no alert
channel, because everyone believes it is working.

Every design decision below follows from it.

## Where the state lives

On the inventory position, not the variant:

| Field | Meaning |
| --- | --- |
| `reorderPoint` | At or below this, the position is `LOW`. `null` means no policy. |
| `reorderTarget` | What a restock should bring it back up to. Suggestion only. |
| `isReorderEnabled` | `false` mutes alerts. The state is still calculated. |
| `stockState` | `NORMAL` / `LOW` / `OUT_OF_STOCK`. Derived, never set by a client. |
| `previousStockState` | What it was immediately before the last write. |
| `stateVersion` | Incremented only when the state actually changes. |

### Why the position and not the variant

A variant held at the Shop and at the Godown is two different operational
questions. Ten pairs at the counter with a reorder point of five is fine; ten in
a warehouse that supplies the counter may not be. A single threshold on the
variant would have to be wrong for one of them, and a total across locations
would hide an empty shop behind a full warehouse.

### Why `quantity === 0` is `OUT_OF_STOCK` even with no policy

`LOW` is a comparison and needs a threshold, so a position with no reorder point
is never `LOW`. But **empty is not a comparison**. A shelf with nothing on it has
nothing on it whether or not anybody configured a number, and reporting that as
`NORMAL` would be a plain falsehood on the one screen that exists to catch it.

The practical consequence, and it is the intended one: **a position with no
policy never raises a low-stock alert and still raises an out-of-stock one.**
That matches how people work — nobody sets thresholds before they need them, and
everybody wants to know when a shelf is empty.

The rule lives in exactly one place: `calculateStockState` in
`src/modules/inventory/stock-state.ts`.

## The derivation is atomic, and that is the whole trick

The state is computed by an **aggregation-pipeline update**, in the same
operation that changes the quantity — see `stock-state.pipeline.ts`.

The obvious alternative is: increment, read the result back, work out the state
in Node, write it. That is two round trips with a window between them, and the
window is where the bug lives:

> Two sales fulfil concurrently against a position of 6 with a reorder point of
> 5. Both decrement, both read back, both compute a state. One computes from a
> stale quantity. Worse — **both observe `previousStockState` as `NORMAL`, and
> both raise a low-stock alert for the same crossing.**

With the pipeline, MongoDB evaluates all of it server-side against the document
being written:

```
quantity            changed
stockState          recomputed from the NEW quantity and this row's own policy
previousStockState  captured from the value being replaced
stateVersion        incremented ONLY when the state actually changed
```

`findOneAndUpdate({ returnDocument: 'after' })` then returns a document carrying
a `from -> to` pair the database itself computed, and a version unique to that
crossing. Two concurrent crossings get two different versions; twenty mutations
that never leave `LOW` share one.

**Mongoose 9 requires `updatePipeline: true`** on every one of these calls. Without
it the driver rejects the array with `Cannot pass an array to query updates`.

### Two implementations of one rule, and the test that keeps them honest

`calculateStockState` (TypeScript) and `stateExpression` (MongoDB) are the same
rule written twice. That duplication is deliberate — the pipeline version is
what makes the derivation atomic — and it is paid for by a **parity test**:
`notifications.e2e.spec.ts` runs a table of quantity/threshold pairs through both
and asserts they agree.

## Which transitions are announced

| From | To | Announced | Why |
| --- | --- | --- | --- |
| `NORMAL` | `LOW` | yes | Somebody should reorder. |
| `NORMAL` | `OUT_OF_STOCK` | yes | One event, not two. A sale that empties a shelf crosses both boundaries. |
| `LOW` | `OUT_OF_STOCK` | yes | The moment that stops a sale. |
| `OUT_OF_STOCK` | `LOW` | **no** | See below. |
| anything | `NORMAL` | no | Recovery is not an alert. |
| same | same | no | The anti-spam rule, by definition. |

### `OUT_OF_STOCK -> LOW` is deliberately silent

The attention event already happened when the position emptied. A partial
delivery arriving is **good news**, and "still low" after a top-up is exactly how
an alert channel becomes noise. Section 52 of the brief asks for this decision to
be documented; this is it.

The counterpart is tested too: a genuine round trip — `LOW -> NORMAL -> LOW` —
does alert again, because the `stateVersion` bump makes it a new event.
Suppression must not become permanent silence.

## When a policy change alone raises an alert

Setting a reorder point of 100 on a position holding 20 makes it `LOW` without a
unit moving, and **that does notify**.

Not notifying would leave a hole rather than avoid noise: the position is already
`LOW` when the next sale arrives, so `previousStockState` and `stockState` match
and no later movement would ever announce it. It would stay silent until it hit
zero. And it is not a spam risk — this runs once per deliberate human edit, and
the same deduplication covers a double-tapped save.

## Nothing here can fail a stock movement

Notifications are raised from an **after-commit hook** on `TransactionService`,
never inside the transaction:

```
transaction commits -> notification decision -> persist record -> attempt push
```

`TransactionService.onCommitted(session, hook)` registers work that runs after
`withTransaction` returns, outside the transaction. `drainAfterCommit` runs the
hooks in order and **swallows and logs every failure**.

Three writers funnel through that one choke point — inventory, purchase
receiving and sale fulfilment — so all three get the behaviour for free, and none
of them can be made to fail by a notification:

> A failure to create a notification must **not** undo a stock change, a
> movement, a purchase receipt or a sale fulfilment.

`StockAlertService.announce` never throws either. The worst outcome available to
the whole path is that a notification is not written.

## Deduplication is an index, not a check

Per-recipient notification documents carry a **unique partial index**:

```
{ company: 1, recipient: 1, referenceId: 1, stateVersion: 1, type: 1 }
partialFilterExpression: { referenceId: { $exists: true }, stateVersion: { $exists: true } }
```

A check-then-insert would be a race. The index is a guarantee: two writers that
both decide to announce the same crossing produce one document, and the loser
gets a duplicate-key error that `createForRecipients` treats as success — because
it is. The other recipient's notifications are unaffected; one recipient's
failure never costs the others theirs.

It is **partial** because notifications without a reference (a future kind that
is not tied to a crossing) must not collide on a shared `null`.

`sync:indexes` must be run on deploy. Without this index the system still works
and simply spams — which is the failure mode Phase 12 exists to prevent.

## Who gets told

`NotificationRecipientsService.forCompany` resolves the list **server-side**. A
client cannot supply one, and there is no endpoint that would accept one.

- roles: `ADMIN` and `MANAGER` — the people who can act on it
- `STAFF` is excluded: they read the low-stock screen, they do not set thresholds
- membership must be active **and** the user must be active
- a `SUPER_ADMIN` with no membership in the company gets nothing; the platform
  grant is narrow, and it is not a licence to receive another company's alerts
- capped at 50 recipients, logged when exceeded rather than silently truncated

## Preferences gate delivery, never the record

`NotificationPreference` is per **user**, not per membership — a person's phone
does not buzz differently depending on which company they are looking at.

| Preference | Default |
| --- | --- |
| `pushEnabled` | true |
| `lowStockPushEnabled` | true |
| `outOfStockPushEnabled` | true |

> **A preference never suppresses the in-app record.** Every eligible recipient
> gets the notification in their centre and in their unread count; only the push
> is optional.

An operational alert somebody can silently never receive is worse than one they
can mute.

## Push delivery

`PushDeliveryProvider` is an abstract class bound through the
`PUSH_DELIVERY_PROVIDER` token:

- `ExpoPushProvider` in the application — one HTTPS POST to
  `https://exp.host/--/api/v2/push/send`, batched at 100 messages, 10-second
  timeout, positional ticket matching
- `FakePushProvider` in tests — records what would have been sent, sends nothing

**Implementations must not throw.** A failure is reported in the result, never
raised. A `DeviceNotRegistered` ticket puts the address in `invalidTokens` and
the service deactivates that row.

### Why not `expo-server-sdk`

It is one HTTPS POST and two error codes. The dependency would add a package to
the production tree, a version to track and a chunking implementation to trust,
to save roughly forty lines that are easier to read than the wrapper. If push
grows a second transport, revisit.

### Tokens are treated as credentials

Anyone holding a push address can send a notification that appears to come from
this app.

- `PushToken.token` is `select: false`; the delivery path is the only code that
  reads it, with an explicit `.select('+token user')`
- `toClientJson` strips it, and no response anywhere returns it
- **never logged in raw form.** `describeToken` yields `…AbCdEf (41 chars)` —
  enough to correlate a support question, useless to replay
- registration is an upsert on `(user, token)`, so an app that calls it on every
  launch cannot accumulate rows
- sign-out **deactivates** rather than deletes: the row is what explains, later,
  why a particular phone went quiet

## Endpoints

All under `api/v1`. Every notification route acts on the caller's own
notifications.

| Method | Path | Authority |
| --- | --- | --- |
| `GET` | `/notifications` | ownership |
| `GET` | `/notifications/unread-count` | ownership |
| `PATCH` | `/notifications/:id/read` | ownership |
| `PATCH` | `/notifications/read-all` | ownership |
| `GET` | `/notifications/preferences` | ownership |
| `PATCH` | `/notifications/preferences` | ownership |
| `POST` | `/notifications/push-token` | ownership, rate limited |
| `POST` | `/notifications/push-token/deactivate` | ownership, rate limited |
| `GET` | `/inventory/low-stock` | `inventory:read` |
| `PATCH` | `/inventory/:id/reorder-settings` | `inventory:reorder_settings` |

### Why the notification routes carry no `@RequirePermissions`

Every query in `NotificationsService` carries `recipient: <authenticated user>`
in its filter. That is an **ownership check**, and for this purpose it is
strictly stronger than a permission: a permission says "people like you may do
this", ownership says "this is yours".

Section 41 of the brief offers `notification:read` / `notification:update` /
`notification:preferences`; section 42 immediately points out that a user must
not need ADMIN authority to mark their own notification read. Three permissions
that every role would hold, guarding operations that are already
ownership-scoped, would be three more rows in the matrix and no more security —
and a permission that is never withheld teaches readers of the matrix that
permissions do not mean much.

Marking somebody else's notification read returns **404, not 403**. Confirming
that another user's notification exists would be a small disclosure for no
benefit.

### Why `inventory:reorder_settings` is its own permission

Both it and `inventory:adjust` are supervisory, but they are wrong in different
ways. An adjustment falsifies the **count**; a reorder policy falsifies the
**alarm** — set every point to zero and the system goes quiet while the shelves
empty, and nothing in the movement ledger records that anybody did it.

Distinct entries mean an operator can grant one without the other, and mean
"who silenced the low-stock alerts" has a different answer from "who corrected
the count".

It sits with `MANAGER` and `ADMIN`. `STAFF` reads the low-stock screen and acts
on it; `STAFF` cannot turn the alerts off.

### Reorder settings: absent is not null

`PATCH /inventory/:id/reorder-settings` follows PATCH semantics literally:

```
field omitted   leave the current setting alone
field = null    clear it
field = number  set it
```

`{ "reorderTarget": null }` must clear a target without touching the point, which
an "omitted means null" reading would make impossible.

`reorderTarget >= reorderPoint` is checked in the **service**, not the DTO,
because when only one of the two is in the body the comparison is against the
stored value — which a DTO cannot see. Restocking to below the level that
triggers the alert would raise it again immediately.

### `GET /inventory/low-stock`

The state restriction is applied as a **service argument**, not a query
parameter, so no request can widen the endpoint to include healthy stock. A
"low stock" endpoint that can be asked for healthy stock is an endpoint whose
name lies. `?state=` narrows further, to `low` or `out_of_stock`, and nothing
else is accepted.

Default order is emptiest first. On a list of things needing attention, the ones
nearest zero are the ones somebody should look at.

## Indexes

Added by this phase, all created by `pnpm --filter @stocker/api sync:indexes`:

| Collection | Index | Purpose |
| --- | --- | --- |
| `inventories` | `{ company, stockState, updatedAt }` | the low-stock screen and the dashboard counts |
| `inventories` | `{ company, location, stockState, updatedAt }` | the same, narrowed to one location |
| `notifications` | `{ company, recipient, createdAt }` | the centre, newest first |
| `notifications` | `{ company, recipient, isRead, createdAt }` | the unread count, as an index-only scan |
| `notifications` | unique partial `(company, recipient, referenceId, stateVersion, type)` | **the deduplication guarantee** |
| `push_tokens` | unique `{ user, token }` | one row per device |
| `push_tokens` | `{ user, isActive }` | the delivery lookup |
| `notification_preferences` | unique `{ user }` | one row per person |

## Migration

```
pnpm --filter @stocker/api migrate:phase12
pnpm --filter @stocker/api sync:indexes
```

Back-fills `stockState` on positions written before this phase. It is idempotent,
never touches a quantity, and is safe to run against a live database.

It writes `previousStockState` **equal to** `stockState` and `stateVersion` at
zero, which makes the migration **silent**: every migrated position reads as "no
transition", so back-filling a warehouse full of empty positions does not produce
a notification storm for events that happened weeks ago. The first real
transition afterwards bumps the version to 1 and is announced normally.

It sets **no thresholds**. There is no defensible way to guess what "low" means
for somebody else's stock, and a guessed threshold is worse than none: it would
either cry wolf or stay quiet, and in both cases a person would trust a number
nobody chose.

## Dashboard counts

`GET /reports/inventory/summary` gains three figures, all counted from the
**stored** state rather than recomputed — the report and the alerting must agree
about what is low, and they can only be guaranteed to agree by reading the same
field:

- `lowStockPositions`
- `outOfStockPositions`
- `reorderPolicyPositions` — how many positions have a threshold at all

The third is what stops the first being misread. `lowStockPositions: 0` means
"nothing is running out" only if somebody has said what running out means; with
`reorderPolicyPositions: 0` alongside it, a shop that has configured nothing can
be told so rather than shown a reassuring zero.

## What this phase deliberately does not do

- **No Redis, no BullMQ, no message broker, no background worker.** Notifications
  are raised inline from an after-commit hook. If throughput ever demands a
  queue, the hook is the seam to put one behind.
- **No automatic purchase orders.** `suggestedReplenishment` is a number for a
  person to act on. No screen offers a button that would order anything.
- **No email, no SMS.** In-app records plus optional Expo push.
- **No forecasting.** The rule is `quantity <= reorderPoint`, and it is
  understandable by the person who set the threshold.
- **No historical stock-state snapshots.** The ledger already explains how a
  position got where it is.
- **No client-side recalculation.** Every screen reads `stockState`; a
  `quantity <= reorderPoint` in a component would be a third implementation of
  the rule, free to disagree with the two that decide whether to notify.

## Verification status

The whole delivery path — recipient resolution, preference filtering, token
lookup, invalid-token retirement — is exercised end to end against
`FakePushProvider`, which records messages and sends nothing.

> **No real push notification has been delivered to a physical device, and
> nothing in this repository asserts that one has.** Expo push registration
> requires a development build and an EAS project id; in Expo Go on SDK 53+ it is
> not available at all. `acquirePushToken` reports that state rather than failing,
> and the settings screen says so in words.

Delivery to a real device remains unverified.
