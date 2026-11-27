# Reporting

Phase 8. Dashboard, trends, rankings and activity, built as **read-only
projections** of the domains Phases 4–7 already own.

There is no reporting collection, no rollup table, no materialised summary and
no cache. Every figure below is computed from the transactional documents at the
moment it is asked for. That is a deliberate constraint rather than a stage on
the way to something else: the instant a report has its own copy of the data,
"the dashboard disagrees with the sales screen" becomes a state the system can
be in, and there is no longer an obvious answer to which one is right.

---

## Contents

- [The rules](#the-rules)
- [Date ranges](#date-ranges)
- [Timezones](#timezones)
- [Bucketing](#bucketing)
- [Metric definitions](#metric-definitions)
- [Return handling](#return-handling)
- [Walk-in handling](#walk-in-handling)
- [Endpoints](#endpoints)
- [Permissions](#permissions)
- [Aggregation strategy](#aggregation-strategy)
- [Indexes](#indexes)
- [Performance](#performance)
- [Known limits](#known-limits)

---

## The rules

**Read-only.** Every route is a `GET`. Every service injects Mongoose models and
nothing else — no reporting service has a reference to `InventoryWriteService`,
`SalesFulfillmentService` or `PurchaseReceivingService`, so there is no path from
a report to a write. That is a structural guarantee, not a convention.

**Company-scoped.** Every pipeline begins with `companyFilter(context.id)`, which
is the only place a company id is turned into an `ObjectId`. The context comes
from `CompanyContextGuard`, which verified membership before the handler ran. No
route accepts a company id and none could — there is no parameter for it.

The `ObjectId` conversion matters more than it looks. A **string** company id
compared against an `ObjectId` field matches nothing, silently: the report would
come back as a page of zeros rather than an error, which is the most dangerous
failure this module could have. One constructor, used everywhere, is what
prevents it.

**No arbitrary input reaches an aggregation stage.** Groupings, sorts, buckets,
presets and activity kinds are all **enums**. The service maps the enum to a
specification it owns. A request cannot name a field, supply an object, or
express anything the enum does not contain. See `dto/reports-request.dto.ts`.

**Nothing is called revenue.** This application has no cost-accounting model, no
tax model and no expense model. What it has is the sum of what was charged on the
lines of sales that were fulfilled, and that is called `salesSubtotalPaise`.
There is no `profit`, no `margin`, and no field holding the difference between
sales and purchases.

---

## Date ranges

**Every period is half-open: `[from, to)`.** `from` is included, `to` is
excluded.

This is not a stylistic choice. A closed interval forces every caller to pick an
end instant — 23:59:59? `.999`? `.999999`? — and whichever they pick silently
drops whatever falls in the gap. With a half-open interval, consecutive periods
tile the timeline exactly: yesterday's `to` **is** today's `from`, and no instant
belongs to both or to neither.

A request specifies its period in one of three ways, in this precedence:

| Given | Behaviour |
| --- | --- |
| `from` **and** `to` | Used as given. ISO-8601 instants, interpreted as absolute. |
| `preset` | Resolved server-side against `tzOffsetMinutes` and the server clock. |
| neither | `LAST_30_DAYS`. |

One instant without the other is treated as absent: a half-specified range has no
sensible completion, and guessing would silently answer a question nobody asked.

Refused, all with `REPORT_INVALID_RANGE`:

- reversed (`to <= from`)
- **empty** (`from === to`) — under a half-open interval this selects no instant
  at all, so a page of zeros would look like a quiet day rather than a malformed
  question
- longer than `MAX_PERIOD_DAYS` (1096)
- unparseable

### Presets

`TODAY`, `YESTERDAY`, `LAST_7_DAYS`, `LAST_30_DAYS`, `THIS_MONTH`, `LAST_MONTH`,
`CUSTOM`.

Every preset ends at the **exclusive end of its calendar period**, not at `now`.
`TODAY` therefore runs to tomorrow's local midnight. That keeps consecutive
periods tiling, keeps `TODAY` and `YESTERDAY` the same shape, and costs nothing
in the data — no record carries a future timestamp.

`LAST_7_DAYS` and `LAST_30_DAYS` are **inclusive of today**: seven calendar days
ending with this one, which is what somebody expects when they tap it at
lunchtime.

`CUSTOM` with no instants falls through to the default rather than being refused.
Custom means "I am supplying the dates", and none were supplied.

---

## Timezones

The database stores UTC and every pipeline works in UTC instants. But *"today"*
is a **calendar** question, and a calendar needs a timezone: at 02:00 IST on the
3rd it is still the 2nd in UTC, so a dashboard that trusted UTC would show an
operator in Mumbai the wrong day's takings for five and a half hours every night.

`tzOffsetMinutes` is the number of minutes to **add to UTC** to get local
wall-clock time. IST is `+330`.

> This is the **opposite sign** to JavaScript's `Date.prototype.getTimezoneOffset()`,
> which returns `-330` for IST. The mobile client negates before sending;
> `report-period.spec.ts` pins the convention on the server side.

It is used for exactly two things: resolving a preset's calendar boundaries, and
aligning trend buckets to local midnight. It never moves a stored timestamp.

**The mobile app does not use presets.** It computes explicit `from`/`to`
instants from the device's own calendar and sends those, so a phone in Mumbai and
a phone in London each ask for exactly the range their operator meant. The preset
path exists so the API is usable without a client that does date arithmetic — a
script, a support engineer with `curl`, a future integration — and because a
preset resolved on the server is a preset with tests around it.

---

## Bucketing

Trends group by `HOUR`, `DAY`, `WEEK` or `MONTH`. Omitted, the bucket is chosen
from the span:

| Span | Bucket |
| --- | --- |
| ≤ 2 days | `HOUR` |
| ≤ 31 days | `DAY` |
| ≤ 120 days | `WEEK` |
| longer | `MONTH` |

The thresholds are about **legibility**: a day of trading is interesting hour by
hour, a month is interesting day by day, and a year is a wall of noise unless it
is monthly.

A bucket too fine to render is **coarsened, not refused**. Somebody who asks for
two years of hourly sales has asked a reasonable question badly; answering it
weekly is more useful than a 400, and the response echoes the bucket actually
used. The cap is `MAX_TREND_POINTS` (400).

Two properties the trends depend on:

**Zero-filling.** A `$group` returns only the buckets that had documents, so a
quiet Tuesday simply does not appear and a chart drawn from the raw result joins
Monday to Wednesday. The skeleton is generated in `enumerateBuckets` and the
aggregation is merged into it, so a quiet day is an explicit zero — which is what
actually happened.

**Clamping to now.** Buckets that have not started yet are omitted. Without it, a
chart of today would draw the rest of the afternoon as a row of zeros that reads
as "we sold nothing this afternoon" rather than "the afternoon has not happened".
A consequence worth knowing: the first and last buckets of a period may be
partially covered, so a half-day should not be read as a bad day.

`$dateTrunc` and `enumerateBuckets` are two independent implementations of the
same truncation, and they **must** agree. `startOfWeek: 'sunday'` is passed
explicitly rather than relied on as a default for exactly this reason: if they
disagreed by one boundary, every bucket key would miss the skeleton and the whole
series would silently read zero.

---

## Metric definitions

### Sales

All measured on **`fulfillment.at`** — the moment the goods actually left — not
on `createdAt` (when somebody typed it in) or `orderDate` (what they dated it). A
sale drafted on Friday and handed over on Monday belongs to Monday.

| Metric | Definition |
| --- | --- |
| `fulfilledOrders` | Count of sales whose `fulfillment.at` falls in the period. |
| `unitsSold` | Σ `items.quantity` over those sales. |
| `salesSubtotalPaise` | Σ `subtotalPaise` over those sales — itself Σ `quantity × unitSellingPricePaise` over their lines. |
| `averageOrderValuePaise` | `salesSubtotalPaise / fulfilledOrders`, whole paise. **0** when there were none. |
| `returnedOrders` | Count of sales whose `returnRecord.at` falls in the period. |
| `returnedUnits` | Σ `items.quantity` over those. |
| `returnedSubtotalPaise` | Σ `subtotalPaise` over those. |
| `salesAfterReturnsPaise` | `salesSubtotalPaise − returnedSubtotalPaise`. **Can be negative.** |
| `walkInOrders` | Fulfilled sales in the period with no customer. |

**The critical clause: current status is irrelevant.** `Sale.status` is a single
field, so a sale fulfilled on the 3rd and returned on the 10th reads `RETURNED`
today and carries no trace of `FULFILLED`. A pipeline filtering on
`status: 'FULFILLED'` would therefore erase that sale from the 3rd — a day that
is over. Run the March report in March and it says one thing; run it in April and
it says less, with no error and no clue why.

So the filter is on the **date field alone**. Only a fulfilled sale has a
`fulfillment.at`, which makes the field's presence the fact worth testing.

### Purchases

Two clocks, **never mixed**.

| Basis | Measured on | Meaning |
| --- | --- | --- |
| `ordered` | `PurchaseOrder.orderDate` | A commitment to a supplier. |
| `received` | `PurchaseReceipt.receivedAt` | Goods physically arriving. |

An order placed on 28 March and delivered on 2 April is **March's commitment and
April's arrival**. Both are true; neither is the other. Adding them would
double-count the delivery.

| Metric | Definition |
| --- | --- |
| `ordered.orders` | Purchase orders dated in the period with status `ORDERED`, `PARTIALLY_RECEIVED` or `RECEIVED`. |
| `ordered.units` | Σ `items.orderedQuantity`. |
| `ordered.subtotalPaise` | Σ `subtotalPaise`. |
| `received.receipts` | Purchase receipts with `receivedAt` in the period. |
| `received.units` | Σ `lines.quantity`. |
| `received.subtotalPaise` | Σ `lines.quantity × lines.unitPurchasePricePaise`. |
| `received.averageReceiptValuePaise` | `subtotalPaise / receipts`. **0** when there were none. |

**Received is the primary measure** — it is the number that agrees with the
inventory ledger and answers "what actually came in". Drafts and cancellations
are excluded from `ordered`: a draft is a thought and a cancellation is a
retracted one. The filter is an `$in` **allowlist**, so a future status defaults
to excluded rather than silently joining the total.

`PurchaseOrder.items.receivedQuantity` is **never** used for a period figure — it
is a lifetime running total with no date on it.

### Inventory

Current state, from the `inventory` collection. **No period applies**, and
`/reports/inventory/summary` refuses one rather than accepting and ignoring it.

| Metric | Definition |
| --- | --- |
| `positions` | Rows in `inventory` for the company, zero-quantity included. |
| `totalUnits` | Σ `quantity`. |
| `byLocation[].units` | Σ `quantity` per location, one row per member of the enum. |
| `byLocation[].percentage` | Share of `totalUnits`, one decimal. **0** when the total is 0. |
| `zeroStockPositions` | Rows sitting at exactly zero. |
| `variantsWithStock` | Distinct variants with ≥ 1 unit somewhere. |

Current stock is **never** reconstructed by replaying the ledger. That would cost
more every year and would produce a *different* answer the moment the two
disagreed — at which point the report would be quietly asserting the shelves are
wrong. The inventory rows are authoritative; the ledger explains how they got
that way.

A variant with 0 at the Shop and 5 at the Godown contributes **1** to
`zeroStockPositions` **and 1** to `variantsWithStock`. Those answer different
questions and must not be conflated — the variant is not out of stock.

**There is no inventory valuation, deliberately.** Valuing stock needs a costing
method — FIFO, weighted average, standard cost — and this application has none.
The ledger stores a `unitCostPaise` snapshot on purchase movements, which is the
raw material a future costing model would use, but multiplying today's quantity
by some purchase price would produce a number that looks like an accounting
figure and is not one.

### Movements

Measured on `InventoryMovement.createdAt`.

Each row carries **both** `units` (the magnitude that moved, always positive) and
`netUnits` (the signed effect on stock).

**The signed-adjustment trap.** `ADJUSTMENT` is the one movement type whose
stored `quantity` carries a sign: `-40` is forty units written off. Every other
type stores a positive quantity and takes its direction from the type. A pipeline
summing `quantity` naively would report a write-off of forty as forty units
gained. An adjustment of `-3` and one of `+5` is: `movements 2`, `units 8`,
`netUnits +2`.

**There is no grand total.** Adding every row's `units` would count a transfer
twice — one transfer writes both a `TRANSFER_OUT` and a `TRANSFER_IN`, the same
shoes counted at both ends of their walk across the yard. The named totals each
count one thing once:

| Total | Counts |
| --- | --- |
| `unitsReceived` | `PURCHASE` units. |
| `unitsIssued` | `SALE` units. |
| `unitsReturned` | `RETURN` units. |
| `unitsTransferred` | `TRANSFER_OUT` units only — **one leg**. |
| `netAdjustmentUnits` | Signed sum of `ADJUSTMENT`. |

> **`movementSummary.unitsReturned` and `salesKpi.returnedUnits` will differ, and
> that is correct.** `MovementType.RETURN` covers both sale returns and manual
> Phase-5 returns that have no sale behind them. They measure different
> populations. They are never rendered adjacent to each other.

### Products

| Metric | Definition |
| --- | --- |
| `activeProducts` | `products` with `isActive: true`. |
| `activeVariants` | `product_variants` with `isActive: true`. |
| `productsWithStock` | Active products with ≥ 1 **active** variant holding stock. |
| `productsWithoutStock` | `activeProducts − productsWithStock`, clamped at 0. |
| `newProducts` | Products created in the period. |

Products and variants are **different dimensions** and are never added. Two
hundred articles in five sizes each is 200 products and 1,000 variants; a single
"1,200 items" would be a number about nothing.

"With stock" is restricted to active on **both** sides. Mixing an unrestricted
numerator with a restricted denominator is how a report ends up claiming negative
products.

### Customers

| Metric | Definition |
| --- | --- |
| `activeCustomers` | `customers` with `isActive: true`. |
| `newCustomers` | Customers created in the period. |
| `customersWithPurchases` | Distinct **named** customers with ≥ 1 sale fulfilled in the period. |
| `walkInOrders` | Fulfilled sales in the period with no customer. |
| `walkInSubtotalPaise` | What those came to. |

---

## Return handling

**Gross fulfilment and returns are reported separately, and never silently
netted.**

- A sale fulfilled in the period counts in `fulfilledOrders` / `unitsSold` /
  `salesSubtotalPaise`, **whatever its status is now**.
- A sale returned in the period counts in `returnedOrders` / `returnedUnits` /
  `returnedSubtotalPaise`, **whatever period it was sold in**.
- A sale fulfilled *and* returned inside one period counts in **both**. That is
  two real events, not double counting.
- `salesAfterReturnsPaise` is the only netted figure, and its name says so. It is
  never called revenue.

`salesAfterReturnsPaise` **can be negative** — a period consisting mostly of
returns against earlier periods' sales subtracts from a period it never added to.
It is returned as-is, never clamped, and the mobile chart renders a negative bar.

Top-selling rankings carry `unitsSold`, `unitsReturned` and `netUnits`, and are
**ordered on `unitsSold`**. Ordering on the net figure would be the silent
subtraction this module refuses everywhere else; showing the returned count
beside the sold one lets the reader do the subtraction and see that they are
doing it.

> ⚠️ `returnedSubtotalPaise` charges the **full** `sale.subtotalPaise` to the
> return period. That is exact today only because a return reverses every line of
> the sale and `Sale.returnRecord` is a single sub-document. **If partial returns
> are ever added, this formula changes shape, not just value** — it would keep
> returning a plausible wrong number.

---

## Walk-in handling

A sale with no customer (`customer` absent) is a **walk-in** — a real and common
case on a shop floor, not missing data.

- Counted in `fulfilledOrders`, `unitsSold`, `salesSubtotalPaise`. It is a sale.
- **Excluded from `/reports/customers/top`.** A sale with no customer has no
  customer to rank, and a synthetic "Walk-in" row would put a customer in the
  list that does not exist, cannot be opened, and would usually top it.
- `walkInOrders` and `walkInSubtotalPaise` are returned **alongside** the ranking,
  so the list is honest about what it omits and so the ranking's money reconciles:
  `Σ rows + walkInSubtotalPaise === salesSubtotalPaise`.

Detection uses `$type` rather than `$ne: null`, because "no customer" reaches the
database in two shapes: the field is **absent** on a sale that never had one, and
**null** on one whose customer was cleared. Anything that is not an `objectId` is
not a customer.

---

## Endpoints

All under `/api/v1/reports`. All `GET`.

| Route | Period? | Returns |
| --- | --- | --- |
| `/dashboard` | yes | Composed KPIs plus period-over-period comparisons. |
| `/sales/summary` | yes | `SalesKpiView`. |
| `/sales/trend` | yes | Time series of orders, units, subtotal. |
| `/purchases/summary` | yes | Ordered and received blocks. |
| `/purchases/trend` | yes | Time series of receipts, units, subtotal. |
| `/overview/trend` | yes | Sales subtotal vs purchase subtotal, same buckets. |
| `/products/top-selling` | yes | Ranking. `groupBy=product\|variant`, `sortBy=units\|subtotal`. |
| `/customers/top` | yes | Ranking. `sortBy=orders\|subtotal\|units`. |
| `/inventory/summary` | **no** | Current stock and distribution. |
| `/inventory/top-stocked` | **no** | Variants holding the most stock. |
| `/inventory/movements-summary` | yes | Per-type counts and units. |
| `/inventory/movements-trend` | yes | Received / issued / returned / adjusted over time. |
| `/products/summary` | yes | `ProductKpiView`. |
| `/customers/summary` | yes | `CustomerKpiView`. |
| `/activity` | yes | Paginated, normalised recent activity. |

### The dashboard's shape depends on the caller

Sections the caller may not see are **omitted**, not zeroed. A `sales` block full
of zeros would tell a shop-floor user the company sold nothing today, which is a
lie the client cannot detect. An absent key tells them nothing at all, which is
the truth. Sections the caller may not see are also **never queried**.

### Comparisons

`ComparisonView.changePercent` is **`null` when the previous period was zero.**
Dividing by zero gives infinity, clamping gives a fake 100%, and substituting
zero claims nothing changed when everything did. A first week of trading has
nothing to be up from, and the client says so in words.

The comparison period is the **same length immediately before**, not the previous
calendar unit — comparing a 31-day month against a 28-day one would attribute
three days of trading to a trend.

> Averages and shares return **0**; period-over-period change returns **null**.
> An average is always returned beside its own count, so 0 is unambiguous; a
> share of an empty total genuinely is 0%; a change against a zero baseline is
> undefined and has no adjacent field that reads correctly.

### Activity

Four sources, merged newest-first: **fulfilled sales**, **returned sales**,
**purchase receipts**, and **manual inventory movements**.

"Manual" means a ledger entry **no purchase or sale raised**: `referenceType`
absent or `TRANSFER`. A movement a purchase or a sale caused carries
`PURCHASE_ORDER` or `SALE` and is left out; hand-driven work carries no
reference, except transfers, whose legs carry their transfer record
(`TRANSFER`) and have no feed source of their own. Fulfilling a three-line sale
writes three `SALE` movements; including them would show one sale four times.

A second clause is easy to miss: **`type: { $ne: TRANSFER_IN }`**. One transfer
writes two ledger entries, and both are manual, so both survive the first clause.
The `TRANSFER_OUT` leg is kept — it is the end the operator acted at, and it
carries `counterpartLocation` so the row still names the destination.

The feed exposes the most recent **200** events (`MAX_ACTIVITY_WINDOW`). This is
a real functional limit: an n-way merge must read `skip + limit` from every
source, so page 30 of a 20-row feed would read 2,400 documents to show 20. Older
records are not lost — they are in the sales, purchase and movement histories,
which are indexed for deep paging in a way a merge cannot be. If the feed ever
needs to go deeper, the answer is a `before=<iso>` cursor, not a bigger number.

`meta.total` comes from **real counts**, not from how deep the merge happened to
read. Deriving it from the merge would report "80 events" on page one of a feed
with hundreds, and `hasMore` would be false on a feed that plainly has more.

---

## Permissions

`report:read` gates the reporting surface as a whole. Every route additionally
requires the permission for **what it discloses** — not for which screen shows
it. So `/products/top-selling` requires `report:sales`, because its numbers are
sales value, even though it appears on the product report.

| Permission | STAFF | MANAGER | ADMIN |
| --- | --- | --- | --- |
| `report:read` | ✓ | ✓ | ✓ |
| `report:dashboard` | ✓ | ✓ | ✓ |
| `report:inventory` | ✓ | ✓ | ✓ |
| `report:activity` | ✓ | ✓ | ✓ |
| `report:sales` | | ✓ | ✓ |
| `report:purchases` | | ✓ | ✓ |
| `report:products` | | ✓ | ✓ |
| `report:customers` | | ✓ | ✓ |

The split is by **domain**, not by operation — unlike inventory and sales, where
the split models escalating authority. Every reporting call is a read, so there
is no escalation. What differs is what is disclosed: stock levels and an activity
feed are shop-floor facts the people doing the work already see; company-wide
sales value, purchase costs and customer rankings are commercial facts, and being
able to count stock is not a reason to be shown the takings.

`/customers/top` requires **both** `report:customers` and `report:sales`, because
it discloses both.

**There is no SUPER_ADMIN bypass.** A platform operator who is not a member of
the company holds only `company:read` and `company:manage_users` there, so every
reporting route refuses them. A dashboard is a tenant's commercial position at
its most concentrated. To read a company's numbers they must be given a real
membership, which that company's administrators can see in the member list.

---

## Aggregation strategy

Pushed to MongoDB, kept small and readable. No single pipeline does everything.

**`$unwind` runs after `$match`.** The stage that multiplies the row count only
ever sees documents already narrowed to the period — the difference between
unwinding a month and unwinding the whole history.

**KPIs avoid `$unwind` entirely.** `{ $sum: { $sum: '$items.quantity' } }` sums an
array expression, so a whole basket is one stage rather than one row per line.
Rankings still unwind, because they genuinely need one row per line.

**`$lookup` sub-pipelines carry their own company filter.** A `$lookup` inherits
nothing from the outer stage. A join without its own tenant predicate is a
cross-tenant read wearing a presentation costume — and one that returns a larger,
entirely plausible number.

**`$facet` is used once**, for the inventory summary. It is normally worth
avoiding, because its branches cannot each use an index. This is the exception:
all three branches want the same input selected by the same leading `$match`, and
none could use a further index anyway. The choice is one pass versus three, on a
screen that loads every morning.

**`$lookup` is avoided at scale.** It is per-document: joining a handful of rows
is what it is for, joining thousands is not. Where a join would run once per
group over a large set — `countProductsWithStock` is the case that was measured —
the work is done as a sequence of index-bounded queries narrowed by `$in`
instead. See [Performance](#performance) for the figures that decided it.

**Rankings have a total order.** `_id` breaks every remaining tie, so two items
with identical figures cannot swap places between identical requests.

**Labels are batched.** A ranking resolves its variants in one query and their
products in one more, after the `$limit` — ten rows cost two queries, not twenty.

**A sold item is never dropped for being inactive.** A variant sold in the period
and deactivated afterwards keeps its row with a placeholder label. Filtering it
out would silently remove units from a total.

---

## Indexes

Four added by Phase 8. Each is listed with the report it serves.

| Collection | Index | Serves |
| --- | --- | --- |
| `sales` | `{ company: 1, 'fulfillment.at': 1 }` | Sales KPIs, sales trend, top products, top customers, activity. |
| `sales` | `{ company: 1, 'returnRecord.at': 1 }` | Returns KPIs, activity. |
| `purchase_receipts` | `{ company: 1, receivedAt: -1 }` | Purchase KPIs, purchase trend, activity. |
| `customers` | `{ company: 1, createdAt: -1 }` | New-customers KPI. |

Everything else was already covered. `{company, createdAt}` on movements, sales
and products; `{company, orderDate}` on purchase orders; `{company, location}`
and `{company, quantity}` on inventory; `{company, isActive, …}` on products and
customers.

**Why not reuse `{company, status, createdAt}` for sales?** It gives tight bounds
on the first two keys and leaves the date as a residual filter, so producing one
month means touching every fulfilled sale the company has ever made — cost that
grows with history rather than with the period asked for.

**Why not partial?** Only fulfilled sales carry `fulfillment.at`, so a
`partialFilterExpression` would shrink the index. But a partial index is only
usable when the query's own predicate **provably** satisfies the filter, and a
range on a date is a weaker guarantee than the planner needs to be relied on. A
silently-declined index would turn every sales report into a collection scan with
no error anywhere. The unfulfilled sales cost one null key each, which is a much
better trade. `reports.e2e.spec.ts` asserts the plan actually uses it.

**Why index `receivedAt` when it is within microseconds of `createdAt`?** Because
that closeness is a coincidence of the current implementation, not a property of
the domain. `receivedAt` means "when the delivery arrived"; `createdAt` means
"when the row was written". The day receiving accepts a backdated arrival — a
lorry that came in on Friday, keyed on Monday — the two diverge and every
purchase report silently reports the wrong week.

---

## Performance

Measured, not estimated — and worth reading with the caveats attached.

**The dataset.** One company holding 1,000 products, 3,000 variants, 6,000
inventory positions, 8,220 ledger entries, 800 fulfilled sales (89 of them
returned) across 180 days, 300 purchase orders with 300 receipts, and 400
customers. Bulk-loaded into a MongoDB Atlas M-series replica set; the harness
cross-checks the API's sales figures against the raw documents before measuring,
so the data is coherent rather than merely present.

**The method.** Each endpoint called once as a warm-up and discarded, then seven
times. Median reported. Timings are end-to-end HTTP from a development machine
over the public internet to a hosted cluster, so they include network latency —
a self-hosted or co-located database would be faster.

| Endpoint | Median |
| --- | --- |
| `/sales/summary` | 19 ms |
| `/sales/trend` | 18 ms |
| `/purchases/summary` | 15 ms |
| `/purchases/trend` | 18 ms |
| `/overview/trend` | 20 ms |
| `/customers/summary` | 19 ms |
| `/products/top-selling?groupBy=variant` | 26 ms |
| `/inventory/movements-summary` | 32 ms |
| `/inventory/summary` | 39 ms |
| `/inventory/movements-trend` | 40 ms |
| `/inventory/top-stocked` | 50 ms |
| `/activity` | 55 ms |
| `/products/summary` | 84 ms |
| `/dashboard` | 109 ms |
| `/products/top-selling?groupBy=product` | 198 ms |

**What this does not show.** Nothing about how the write path scales, and nothing
about volumes beyond those above. The occasional outlier in the sample spread
(a few hundred milliseconds, once or twice per endpoint) is network jitter to a
hosted cluster rather than query cost — the best and median readings are within a
millisecond or two of each other throughout.

### Two things this measurement changed

**`/products/summary` was 511 ms, and took the dashboard with it to 648 ms.** The
culprit was `countProductsWithStock`, written as the obvious pipeline: walk
inventory → variant → product with two `$lookup` stages. It reads beautifully and
costs one indexed lookup *per distinct variant* and then one per product — four
thousand lookups on this catalog, growing with it. Narrowing by set instead
(three queries, each an index scan bounded by `$in`) made it 24 ms in isolation
and 84 ms through the endpoint, and the dashboard 109 ms.

The lesson generalises and is worth stating: **`$lookup` is per-document.** It is
the right tool for joining a handful of rows and the wrong one for joining
thousands, however elegant the pipeline looks.

**`/products/top-selling?groupBy=product` is the slowest report at 198 ms**, and
for the same reason — it joins each distinct variant sold to its product before
it can roll up and rank. It is left as it is deliberately: it renders in its own
progressively-loading section rather than blocking a screen, the correctness
tests pin its exact row order including the tiebreak, and rewriting it to roll up
in application memory would move that ordering out of the database late in the
phase for a saving nobody is waiting on. If it ever needs to be faster, the same
set-narrowing trade applies, and the ordering tests are already there to catch a
mistake.

The optimisation order, if a report becomes slow:

1. Read the aggregation. Is `$unwind` before `$match`? Is a `$lookup` running per
   row instead of per group?
2. Read the indexes. `.explain('queryPlanner')` and check for a `COLLSCAN`.
3. Only then consider anything else.

**No Redis, and no backend cache.** Client-side caching is TanStack Query's job
and it does it well: query keys carry the company and the period, so a period the
user has already looked at is instant, and a mutation invalidates only the report
families it actually affects.

One thing to watch rather than pre-solve: a manager's dashboard load fans out to
around a dozen concurrent aggregations, and the only throttle is the client's
`staleTime`. `DashboardService.build` is the single fan-out point, which is
deliberately also the single place a future consolidation would land.

---

## Known limits

- **No historical stock.** The `inventory` collection holds current quantities and
  no history, so "stock as at last Tuesday" cannot be answered. Reconstructing it
  from the ledger's `inventoryAfter` snapshots is possible and out of scope.
- **No low-stock alerts.** Variants have no reorder threshold modelled, and
  inventing one would be a number nobody agreed to. `zeroStockPositions` and
  `productsWithoutStock` are the reliable current-state metrics available now.
- **Fixed timezone offset.** A period straddling a daylight-saving transition is
  computed with one offset throughout, so one of its days is an hour long or
  short. India does not observe DST, which is why this ships. The migration is to
  replace `tzOffsetMinutes` with an IANA identifier — `$dateTrunc` already accepts
  one — and rewrite the JavaScript `truncate`/`advance` helpers to match. **Both
  must change together**, or the zero-fill skeleton stops lining up with the keys
  the database returns.
- **Line money reconciles with `subtotalPaise` only because there is no discount
  or tax.** KPIs sum the stored subtotal; rankings sum
  `quantity × unitSellingPricePaise`. `reports.e2e.spec.ts` pins the identity, so
  the day a discount field lands the test fails rather than two dashboard tiles
  quietly disagreeing.
- **Activity is bounded to 200 events.** See above.
- **`sparse: true` on three pre-existing compound indexes is a no-op** (on a
  compound index, `sparse` skips a document only when *none* of the keys exists,
  and `company` is always present). This affects `{company, customer, createdAt}`
  on sales, `{company, expectedDate}` on purchase orders, and the phone/email
  indexes on customers. No Phase 8 query depends on them; it is write cost and a
  misleading comment rather than a reporting bug. Changing them to
  `partialFilterExpression` requires re-checking the customer-history endpoint
  first, so it is left for a phase that owns those collections.
