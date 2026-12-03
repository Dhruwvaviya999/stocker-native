# Audit trail

**Who performed an important action, in which company, when, and on what request.**

Phase 14. The collection is `audit_logs`; the code is `src/modules/audit`.

---

## What this is for, and what it is not

Four systems in this application look superficially similar. Collapsing any two
of them would make both worse, so it is worth being explicit about which
question each one answers.

| System | Question | Lifetime |
| --- | --- | --- |
| `InventoryMovement` | What happened to STOCK? | Permanent, reconcilable to a shelf |
| `Notification` | What was a PERSON told, and have they read it? | Permanent, with a read state |
| Application logs | What happened technically inside the API? | Ephemeral — rotated, dropped on redeploy |
| **`AuditLog`** | **Who did what?** | **Permanent business history about people** |

The last one is the only one that is persistent history about PEOPLE, and that
is why it is a collection rather than a log line: a log that rotates away next
Tuesday cannot answer a question asked in March.

`AuditLog` deliberately does NOT duplicate the ledger. A stock transfer writes
two `InventoryMovement` rows because two positions changed and each has to
explain its own quantity; it writes ONE audit record, because one person moved
stock once. Two copies of the same fact are two things that can disagree.

---

## The event model

```
_id
company      required, always — see "Tenant isolation"
actorType    USER | SYSTEM
actor        ObjectId | null   (null only when actorType is SYSTEM)
actorName    snapshot of the actor's name at the time
actorRole    snapshot of their role IN THIS COMPANY at the time
action       from the closed vocabulary
targetType   from the closed vocabulary
targetId     ObjectId | null   — a soft reference, never populated
summary      one readable sentence, ≤ 240 characters
metadata     a few structured facts, bounded and sanitised
requestId    the id of the HTTP request that caused it
createdAt    set by `timestamps`
```

There is **no `updatedAt`**. On an append-only collection it would be a field
that can never change, advertising an operation that must not exist.

There is **no `result` field**. Only successful operations are recorded (see
"Success only"), so a result would read `SUCCESS` on every document and mean
nothing. If security events for *failed* operations are ever added they get
their own action names, per section 59 — not a flag on a success record.

### What is not collected

**No IP address.** This deployment has no trust-proxy configuration, so the
socket address behind a load balancer would be the balancer's, and
`X-Forwarded-For` is a header any client can set. Recording either would be
recording something that looks authoritative and is not. Section 33 permits
omitting it, and it is omitted.

**No user agent.** Large, high-cardinality, and identifying. It answers no
question this trail is for. Section 34.

**No email address.** `actorName` is what a human reading a feed needs, and
`actor` is a stable id for anyone who has to resolve the account. Section 60.

---

## Action vocabulary

`src/modules/audit/enums/audit-action.enum.ts`. Values are a wire contract —
they reach the mobile client verbatim and are pinned there by
`features/audit/wire-contract.spec.ts`. **Never rename a member; only add.**

Names describe an EVENT, not an implementation: `SALE_FULFILLED`, never
`SALES_SERVICE_UPDATE_ONE`; `MEMBER_ROLE_CHANGED`, never `PATCH_MEMBERSHIP`. The
reader of an audit trail is a person asking who did what, and quite possibly not
a programmer. Past tense throughout, because every record describes something
that already committed.

| Group | Actions |
| --- | --- |
| Company | `COMPANY_CREATED`, `COMPANY_UPDATED` |
| Membership | `MEMBER_ADDED`, `MEMBER_ROLE_CHANGED`, `MEMBER_DEACTIVATED`, `MEMBER_REACTIVATED`, `MEMBER_REMOVED`, `MEMBER_PASSWORD_RESET` |
| Catalog | `CATEGORY_*`, `BRAND_*`, `PRODUCT_*`, `VARIANT_*` — each `CREATED` / `UPDATED` / `DEACTIVATED` / `REACTIVATED` |
| Inventory | `INVENTORY_STOCK_IN`, `INVENTORY_STOCK_OUT`, `INVENTORY_TRANSFER`, `INVENTORY_ADJUSTMENT`, `INVENTORY_RETURN`, `INVENTORY_REORDER_SETTINGS_UPDATED` |
| Purchasing | `SUPPLIER_*`, `PURCHASE_CREATED`, `PURCHASE_SUBMITTED`, `PURCHASE_CANCELLED`, `PURCHASE_RECEIVED` |
| Sales | `CUSTOMER_*`, `SALE_CREATED`, `SALE_CONFIRMED`, `SALE_CANCELLED`, `SALE_FULFILLED`, `SALE_RETURNED` |

### What is deliberately absent

An entry exists only if some code path actually emits it. A vocabulary padded
with events nobody writes is worse than a short one: a filter offers
`AUTH_LOGIN`, an investigator selects it, gets nothing, and cannot tell "it never
happened" from "we never recorded it".

**Authentication is not audited.** `AUTH_LOGIN`, `AUTH_LOGOUT`,
`AUTH_REFRESH` and friends are absent, and the reason is structural rather than
an omission: authentication is not company-scoped. A login happens before any
company is selected, and this collection's central invariant is that every
record belongs to exactly one company (below). The choice was between weakening
that invariant for every query in the module, or not auditing an event that has
no company. The invariant won.

**Failed logins are not recorded.** Section 30 warns against persisting raw
email values for failed attempts without a documented reason, and there is no
such reason here. Rate limiting and application logging already cover the
operational need.

**Notification preferences and push tokens are not audited.** Both are per-USER
and cross company boundaries — `updatePreferences(userId, dto)` takes no company
— so they have the same problem authentication does. A push token additionally
must never be stored (section 61), which would leave a record saying "a device
was registered" with no identifying detail, at app-launch frequency. Section 68
is explicit that the trail is selective.

**Draft edits are not audited.** `PATCH /purchase-orders/:id` and
`PATCH /sales/:id` only work on drafts, which commit nothing. Sections 28 and 29
list create, submit, cancel, receive / create, confirm, cancel, fulfil, return —
and those are what is recorded.

**Reads are not audited.** No `GET` produces a record. Section 69 permits this
for Phase 14, and the volume argument is decisive: a single inventory screen
issues several reads, so read auditing would produce a collection dominated by
people looking at things. Noted as a limitation below.

---

## Target vocabulary

`COMPANY`, `MEMBERSHIP`, `CATEGORY`, `BRAND`, `PRODUCT`, `VARIANT`, `INVENTORY`,
`SUPPLIER`, `PURCHASE_ORDER`, `CUSTOMER`, `SALE`.

`(targetType, targetId)` is a **soft reference**. It is deliberately not a
Mongoose `ref` and nothing populates it: an audit record has to stay readable
after its target is gone, and a join that returned null would turn a historical
fact into a blank row. `MEMBER_REMOVED` is the case that proves it — the
membership is deleted before the record is written, and the summary carries the
identity.

---

## Actor

The actor comes from the **authenticated server context**, always. Every audited
service method takes it as an explicit parameter, sourced from the
`@CurrentUser()` the JWT guard resolved.

**No DTO in this application carries an actor field**, and the global validation
pipe runs with `forbidNonWhitelisted` — so a client that sends `actor`,
`actorId`, `performedBy` or `createdBy` gets a 400 rather than having it quietly
ignored. Asserted in `audit.e2e.spec.ts`.

The actor is *not* carried in AsyncLocalStorage, unlike the request id. An audit
record's actor decides what the record means, so it stays a parameter a reader
can see at the call site.

### Snapshots

`actorName` and `actorRole` are copied at the moment of the event and never
re-read.

Looking the account up at display time would answer a different question.
"Rahul changed a price" has to keep saying Rahul after the account is renamed,
deactivated or deleted; and a demotion tomorrow must not rewrite what authority
an action was taken under today. An audit trail whose names and roles move under
it is not evidence of anything.

The name, and not the email — see "PII policy".

`actorRole` is **absent**, not null, when the actor held no membership: a
SUPER_ADMIN acting under the narrow platform grant. Absent is a fact about their
standing, not a gap.

### SUPER_ADMIN

A platform operator acting inside a company is recorded by name, exactly like
anybody else. Section 6: privileged access is the access most worth recording,
and nothing hides the actor because of their global role.

A password reset by a SUPER_ADMIN with no membership in the company is marked
in the record itself as well: the `MEMBER_PASSWORD_RESET` summary reads
"Platform administrator reset the password of …" and the metadata carries
`byPlatform: true` (absent on a company administrator's reset). The operator is
in no member list and a reset hands somebody that member's login, so the
company's administrators must be able to tell from the trail alone that the
platform did it, not one of them. The password itself is never recorded.

A shared account's reset is recorded in every company the account belongs to,
not only the one the operator went through: the new password works, and the
old sessions end, in all of them. Each record uses that company's own
membership and username and never names the company the reset went through, so
one tenant does not learn where else the person works.

They cannot READ the trail without a real membership — see "Permissions".

### System events

`actorType: SYSTEM` with `actor: null` means nobody was authenticated. The only
things that write one are the development seed scripts in `src/scripts`, where
shell access was the authority. Inventing a person to attribute a seed to would
put a name in the trail that never performed the action.

"Nobody did this, the server did" and "we failed to record who did" are
different facts. `actorType` is what keeps them distinguishable.

---

## Tenant isolation

**`company` is required on every record, with no exceptions.**

Every query in `AuditQueryService` filters on it, and `company` is the first key
of every index on the collection — so a query without it would be both wrong and
slow. `findById` puts the company clause in the QUERY rather than checking after
the read: a `findById` followed by an `if` is one early return away from a leak.

A record belonging to another company answers **404, not 403**. A 403 would
confirm the id exists somewhere, which is a small disclosure an audit endpoint
should not make — an attacker enumerating ids would learn which are real. A
malformed id takes the same path for the same reason.

`audit.e2e.spec.ts` asserts isolation across the list, every filter, the actor
filter, the target filter, search, and the detail route.

---

## Immutability

The trail is append-only. Three layers say so:

1. **No route.** There is no `PATCH /audit-logs/:id`, no `DELETE /audit-logs/:id`
   and no `POST /audit-logs`. Nest answers 404 for a verb with no handler, and
   the e2e suite tries every one of them.
2. **No service method.** `AuditService` has `record` and nothing else;
   `AuditQueryService` only reads.
3. **A Mongoose hook.** `updateOne`, `updateMany`, `findOneAndUpdate` and
   `replaceOne` all throw. That layer exists so a future service method calling
   `auditModel.updateOne(...)` fails on its first test run rather than silently
   rewriting history.

An action recorded in error is not corrected by editing the record. The
corrective business operation writes its own record, and both stand — the
sequence *is* the history.

**The honest limit:** MongoDB does not enforce append-only. Somebody with
database credentials can rewrite this collection and nothing in the application
would know. Deletes are also not hooked, deliberately — the test suite truncates
collections between cases, and a hook that broke that would be turned off within
a week, which is worse than not having one.

---

## Metadata rules

Metadata is **generated by server code**, never accepted from a request. Even
so, `sanitiseMetadata` enforces:

| Rule | Limit | Why |
| --- | --- | --- |
| Forbidden keys dropped | denylist, normalised | a credential here is a breach whose blast radius is everyone with `audit:read` |
| Scalars and flat arrays only | no nested objects | a nested object is a document, and that is how "the changed fields" becomes "the whole record" one phase later |
| Key count | 12 | an event needing more is describing too much |
| String length | 120 | every value is something somebody typed |
| Array length | 20 | beyond this it is a document, not a fact |
| Serialised size | 2 KB | the backstop; an audit write must never be why a sale fails on document size |

A dropped key is logged **by name only**. Logging the value would be the precise
failure the denylist exists to prevent.

`null` and `undefined` values are dropped rather than stored, so "there was no
previous reorder point" is expressed by the key being absent. That costs
something: a reader cannot distinguish "previously none" from "not recorded".
The alternative would put a key on every record for every fact that did not
apply.

### Before / after

Not stored. For a change, metadata carries the **names of the fields that
changed** — `{ changed: ['baseSellingPricePaise', 'description'] }` — and not
their values. Sections 12 and 25.

The one exception is where the values ARE the event: a role change stores
`previousRole` and `newRole`, because "STAFF → MANAGER" is the whole content of
`MEMBER_ROLE_CHANGED`, and a stock adjustment stores the signed delta with the
before and after quantities, because an adjustment's numbers are what an
investigator compares. Both are two integers or two enum members, not a copy of
a document.

`fieldsChanged` compares against the STORED value, so a mobile client
resubmitting a whole form records nothing. Without that, every save would claim
to have changed every field.

---

## PII policy

The audit collection must not become a second personal-data database.

| Entity | Recorded | Not recorded |
| --- | --- | --- |
| Actor | name (snapshot), user id | email |
| Member | name in the summary, user id, role | email |
| Customer | name in the summary, customer id | phone, email, address, notes |
| Supplier | name in the summary, supplier id | contact person, phone, email, address, notes |

A name in the summary is the minimum that makes an event legible — "Created
customer" with no idea who is useless. Everything else is reachable through the
id by anybody entitled to it, and duplicating it here would put personal data in
an immutable collection that no correction can reach.

`audit.e2e.spec.ts` creates a supplier with a full contact block and asserts
that none of it appears in the record.

---

## Secret policy

Never stored: passwords, password hashes, access tokens, refresh tokens, the
`Authorization` header, session secrets, MongoDB URIs, API keys, push tokens.

Enforced by a normalised denylist in `sanitiseMetadata` — `passwordHash`,
`password_hash` and `PASSWORD-HASH` are the same key — and asserted twice:
`audit-logic.spec.ts` proves the sanitiser drops nineteen spellings, and
`audit.e2e.spec.ts` sweeps every document in the collection after a full
workflow, using the very password the suite created its users with as the
sharpest probe.

When an audit write fails, the log line carries the request id, the action and
the target type. **Not the summary and not the metadata** — the failure of an
audit write is not a reason to print its payload into a log file that has none
of this collection's protections. Section 73.

---

## Transaction interaction

Two shapes, chosen per operation.

### After commit (transactional operations)

Stock operations, purchase receiving and sale fulfilment register the audit
write through `TransactionService.onCommitted` — the same mechanism Phase 12's
low-stock alerts use. Three properties fall out of it, and all three are
required:

1. **Nothing is recorded for work that rolled back.** A hook registered inside a
   transaction that aborts is discarded unrun. An over-transfer that fails the
   stock guard, or a sale line that cannot be issued, leaves no record claiming
   it succeeded.
2. **Nothing is recorded twice on a retry.** A write-conflict retry discards the
   attempt's hooks with its writes, and an idempotent REPLAY never enters the
   transaction at all — `findReplay` returns before `commit` is called.
3. **Auditing cannot fail a stock movement.** The hook runs after the commit,
   where the worst it can do is not happen.

### Immediately after the write (everything else)

Catalog, supplier, customer, membership, company and reorder-settings changes
are one document write each. The audit call sits after it and is awaited, so the
change is durable before the record of it exists — never the other way round.

### Not in the same transaction

Deliberately. The business transaction must not depend on audit availability:
an audit outage that stopped the shop selling would be a worse failure than a
missing record, and it is the failure an operator would fix by turning auditing
off.

---

## Failure policy

`AuditService.record` **never throws**. A failed audit write is logged and
swallowed.

**The resulting limitation, stated rather than hidden:** a successful business
operation can, in a narrow window, end up with no audit record. If the audit
insert fails after the sale has committed, the sale stands and the trail is
incomplete. The window is observable — the failure is logged at `error` with the
request id — but nothing repairs it.

Accepting that is a choice, not an oversight. The alternative is to write the
audit record inside the business transaction, which trades a rare missing record
for an audit outage that stops trading. If a deployment ever needs the stronger
guarantee, the change is to pass the session into `record` and drop the
`try/catch`; the cost is that MongoDB being unable to write `audit_logs` becomes
MongoDB being unable to sell anything.

---

## Duplicate events and idempotency

One committed business event produces one audit record.

**Ownership is at the service, never the controller or an interceptor.** An
interceptor would have to guess whether the operation succeeded and what it
affected; a controller does not know whether the transaction committed. The
service knows both.

The mechanisms that make it exactly one:

- **Replays never reach the audit call.** `runSingleLocation`, `adjustStock`,
  `transferStock`, purchase receiving and sale fulfilment all check for a replay
  and return the stored result before entering the transaction body.
- **Concurrent winners are decided by the same guard the operation uses.** Two
  simultaneous submits race on one conditional update; the loser throws having
  recorded nothing. Two simultaneous fulfilments race on the guarded claim; the
  loser becomes a replay.
- **Nested stock work does not audit.** `receiveStockInSession` and
  `issueStockInSession` record nothing. A four-line delivery is one
  `PURCHASE_RECEIVED`, not one plus four `INVENTORY_STOCK_IN`.
- **A no-op records nothing.** Status changes and field updates compare against
  the stored value first.

There is deliberately **no unique index for audit identity**. Section 55
suggests one "where necessary", and it is not: the mechanisms above already make
duplication impossible, and a unique key would add a failure mode — a legitimate
second event refused because it resembled the first.

---

## Permissions

One permission: **`audit:read`**.

| Role | Access |
| --- | --- |
| STAFF | none |
| MANAGER | `audit:read` |
| ADMIN | `audit:read` |
| SUPER_ADMIN without a membership | **none** |

The audit trail discloses PEOPLE — who changed a price, whose access was
revoked, who cancelled an order — which is a different disclosure from a stock
level or a sales total. That is why it is its own grant rather than arriving
with `company:read` or `report:activity`.

`audit:read` is **not** in `SUPER_ADMIN_COMPANY_PERMISSIONS`. There is no global
audit bypass. A platform operator who could read a tenant's trail without
anybody in that tenant being able to see that they can is exactly the
unaccountable watching an audit system exists to prevent; one who genuinely
needs it is given a real membership, which appears in that company's member list
— and their own actions are then recorded under their own name.

There is no `audit:export`, because nothing exports. A permission that grants
nothing is worse than no permission.

---

## API

```
GET /audit-logs        audit:read   paginated, newest first
GET /audit-logs/:id    audit:read   one record
```

Both require authentication and a verified company context. There is no company
id in either path.

**Filters** — `action`, `targetType`, `actor`, `from`, `to`, `search`, plus
`page` and `limit`. Every one is a closed enum, a validated id, an ISO date or a
length-capped string; the service assembles the MongoDB filter field by field.
Nothing is spread into a query.

**Search** matches an escaped substring of `summary` only. Not metadata —
searching arbitrary structured values would scan fields that were stored to be
read deliberately. Not `requestId` — correlation runs from a record OUT to the
logs, and a filter on it would need an index for a query no screen offers.

**Sort** is fixed: `{ createdAt: -1, _id: -1 }`. There is no `?sort=`. An audit
trail read in any other order is a report, and offering four orders would mean
four indexes on a collection that grows without bound.

An inverted date range is **refused**, not answered with an empty page: an empty
page reads as "nothing happened", which is a different and false claim.

**Errors** reuse the existing codes — `NOT_FOUND`, `PERMISSION_DENIED`,
`VALIDATION_ERROR`. No new error codes were added; section 74's `AUDIT_NOT_FOUND`
and `AUDIT_ACCESS_DENIED` would say nothing the existing ones do not.

---

## Indexes

Four filters exist and one sort. Creating a compound index per filter because
the list has four rows would be exactly the blind indexing Phase 13 spent its
time undoing — so each is justified below by the query it serves.

| Index | Query it serves |
| --- | --- |
| `{company, createdAt:-1, _id:-1}` | the default feed, and any date range with no other filter |
| `{company, action:1, createdAt:-1, _id:-1}` | one action — the most-used filter, because an investigation starts from a KIND of event |
| `{company, actor:1, createdAt:-1, _id:-1}` | one person — the second question, asked as soon as the first identifies somebody |
| `{company, targetType:1, createdAt:-1, _id:-1}` | one kind of thing — "any catalog change" is four actions, and this API does not accept four filter values |

**Every index ends in `_id`.** MongoDB serves a sort from an index only when the
index covers the WHOLE sort key, and `_id` is not implied. An index stopping at
`createdAt` forces a blocking in-memory sort of every matching record on every
page — the defect Phase 13's follow-up measured at 20,006 keys and 92ms per page
on the movement feed. Audit records are written in bursts (a multi-line receipt
commits several inside one millisecond), so `createdAt` alone leaves ties, and a
paginated list over ties shows one row twice and skips another.

The date range needs no index of its own: it is a range on the sort key, served
as a bound on whichever index the equality filter selected.

**Not created**, each for a reason:

- `(company, targetId)` — a specific target is reached from the object it
  belongs to, not by scanning the trail. No screen offers that filter.
- `(company, requestId)` — correlation runs the other way.
- a text index on `summary` — search here is a bounded escaped substring match
  inside one company; a text index would be a second matching semantics for the
  same field and a much larger collection.
- a TTL on `createdAt` — see "Retention".

### Measured plans

25,000 records per company, two companies, 50,000 documents in the collection,
page size 20. Latencies are 25 samples per query on a local replica set; they
are a smoke test of the plan, not a benchmark of anything else.

| Query | Plan | Keys | Docs | Median | p95 |
| --- | --- | --- | --- | --- | --- |
| latest page | `LIMIT<-FETCH<-IXSCAN` on `{company, createdAt, _id}` | 20 | 20 | 1.5ms | 3.7ms |
| latest, page 5 | `LIMIT<-FETCH<-SKIP<-IXSCAN` on the same | 100 | 20 | 1.3ms | 1.8ms |
| action filter | `LIMIT<-FETCH<-IXSCAN` on `{company, action, createdAt, _id}` | 20 | 20 | 1.2ms | 2.2ms |
| actor filter | `LIMIT<-FETCH<-IXSCAN` on `{company, actor, createdAt, _id}` | 20 | 20 | 1.0ms | 2.1ms |
| target filter | `LIMIT<-FETCH<-IXSCAN` on `{company, targetType, createdAt, _id}` | 20 | 20 | 0.8ms | 1.6ms |
| date range | `LIMIT<-FETCH<-IXSCAN` on `{company, createdAt, _id}` | 20 | 20 | 0.7ms | 1.0ms |
| action + date range | `LIMIT<-FETCH<-IXSCAN` on `{company, action, createdAt, _id}` | 20 | 20 | 0.6ms | 1.0ms |
| summary search | `LIMIT<-FETCH<-IXSCAN` on `{company, createdAt, _id}` | 6,676 | 6,676 | 12.6ms | 48.8ms |

**No `SORT` stage and no `COLLSCAN` on any of them.** Twenty rows cost about
twenty keys, which is what an index-served sort looks like; a blocking sort
would have read every match.

`audit.e2e.spec.ts` asserts the same property as a regression test, at 1,500
records per tenant, failing on either stage and on more than forty keys.

### The search is the one that scans

`summary search` reads 6,676 keys to return 20, and that is inherent rather than
a defect: an escaped substring match cannot use an index for the MATCH, so
MongoDB walks the sort index in order and tests each summary until it has a
page. A common term is cheap; a term matching nothing walks the whole company.

The bound is a company's own records, so it grows with that company rather than
with the deployment. A text index would fix the scan and was not added — see the
index table above for why.

### The stray indexes this measurement caught

The first run of the harness listed two indexes nothing used:

```
company_1        from `index: true` on the company prop
action_1         from `index: true` on the action prop
```

Both were redundant. `{company}` is a strict prefix of all four compound
indexes, and `{action}` alone answers no query — every action filter is scoped
to a company. They were pure write cost, and they existed because `index: true`
had been added to the props at the same time as the compound indexes below.
Removed. Section 64: an index needs a query, not a hunch.

### Write cost

| | Median | p95 |
| --- | --- | --- |
| One audit insert | 15.7ms | 17.7ms |
| A bare insert, same database, no indexes | 15.8ms | 17.1ms |

The two are the same, which is the answer to section 70: **the indexes cost
nothing measurable, and the ~16ms is this machine's journaled write latency on a
single-node replica set.** It is a property of the disk, not of auditing.

What it does mean is that an audited operation returns roughly one write later
than an unaudited one, because the post-commit hook is awaited before the
response. That is the price of the record existing before the caller is told the
operation worked.

---

## Retention

**Audit logs are currently retained indefinitely. Nothing deletes them.**

There is no TTL index, no scheduled cleanup and no delete endpoint. Section 67
is explicit that retention is a business and legal policy decision, and the
project has not made one — so the default is to keep everything, which is the
recoverable direction. Deleting history you turn out to need is not.

The consequence is that this collection grows without bound. At the write rate a
small retailer produces — tens of business operations a day — that is
comfortable for years. It is called out here because the day a policy IS chosen,
the implementation belongs in a migration with a documented cutoff, not in a TTL
index somebody adds quietly.

---

## Known limitations

1. **A committed operation can lack a record.** The post-commit write is
   best-effort; see "Failure policy". Logged, not repaired.
2. **Authentication is not audited**, because it is not company-scoped. There is
   no record of logins, logouts, session revocations or refresh replays.
3. **Notification preferences and push tokens are not audited**, for the same
   structural reason.
4. **Reads are not audited.** There is no record of who LOOKED at a customer, a
   price or the audit trail itself.
5. **No security events.** Denied requests, failed logins and permission
   refusals produce no records. They are visible in application logs, which
   rotate.
6. **Immutability is enforced by the application, not the database.** Anybody
   with database credentials can rewrite the collection.
7. **`null` metadata values are stored as absence**, so "previously none" and
   "not recorded" are indistinguishable on a detail screen.
8. **Offset pagination.** Page N costs N × limit index keys to reach, the same
   trade the rest of the API makes.
9. **No export.** Reading the trail means the API or the mobile screen.
