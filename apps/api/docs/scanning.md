# Barcode scanning

Phase 9. One endpoint with one job: turn a code a camera read into the single
variant in this company that carries it.

Read [`catalog.md`](./catalog.md) first — it owns product identity, and the
difference between an article number, an SKU and a barcode is assumed
throughout. Everything here follows [`tenancy.md`](./tenancy.md).

There is no scanning module, no scan collection and no `scanner:*` permission.
Reading the catalog by barcode is reading the catalog, so the route sits on
`ProductsController` on the permission the other product reads already use.

## The endpoint

```
GET /api/v1/products/barcode/:barcode        product:read
```

| | |
|---|---|
| Declared in | [`catalog.controller.ts`](../src/modules/catalog/catalog.controller.ts), **before** `@Get(':id')` |
| Served by | `ProductsService.findByBarcode` — [`products.service.ts`](../src/modules/catalog/products.service.ts) |
| Parameter | `BarcodeParamDto` — a class, so it is validated |
| Answers | `{ variant, product }` inside the standard success envelope |
| Refuses | `400 VALIDATION_ERROR` (not a barcode) · `404 VARIANT_NOT_FOUND` (not here) |

| Half | Fields |
|---|---|
| `variant` | `id`, `sku`, `barcode`, `size?`, `color?`, `effectiveSellingPricePaise`, `effectivePurchasePricePaise`, `isActive` |
| `product` | `id`, `articleNo`, `articleName`, `unit`, `primaryImage`, `isActive` |

Two indexed queries, no aggregation. This is the one read in the catalog
somebody stands still waiting for, phone held over a box.

`barcode` is **required** here, unlike on `ProductVariantView` — a variant
reached *by* its barcode necessarily has one, and re-checking a field that
cannot be absent invites a branch that can never run. Prices are the
**effective** ones; `override ?? base` computed on a phone is a second place for
a price to be wrong.

## Barcodes are identifiers, not numbers

> **A barcode is never stored, compared or transported as a number.**

`BARCODE_PATTERN` is `^\d{6,64}$`, in
[`product-variant.schema.ts`](../src/modules/catalog/schemas/product-variant.schema.ts).
The field is a `String`, indexed as a string, matched with `$type: 'string'`,
published as a JSON string. Digits are what it is made of; that does not make it
a quantity.

- **Leading zeros are significant.** `0123456` and `123456` are two different
  products. Parsed as a number the first becomes the second, and the scan
  resolves to the wrong item — or to nothing, which is luckier, because at least
  somebody notices.
- **Precision runs out.** The pattern admits 64 digits; `MAX_SAFE_INTEGER` is 16
  long. Past that a code becomes a nearby value that is itself valid-looking.
- **No arithmetic on one has a meaning** — not a sum, a range or an ordering.
- **No check digit is verified.** EAN and UPC carry one, the codes a shop prints
  for itself do not, and rejecting those would put the rule at odds with the
  stock on the shelf.
- **There is no case question**, because digits have no case. `articleNo` and
  `sku` are uppercased on the way in; a barcode is stored exactly as given.
  Remember that before the pattern is ever widened.

## Company-scoped, and one answer for not-found

The query filters on `company` before anything else. A barcode is unique **per
company**, not globally: two tenants may stock the same manufacturer's item and
each must resolve it to their own variant, at their own price.

> **A barcode that does not exist and a barcode belonging to another company
> produce the identical response.**

`404`, `VARIANT_NOT_FOUND`, `No product in this company carries that barcode.` —
one `barcodeNotFound()` helper, used for both.

This is the argument behind `COMPANY_ACCESS_DENIED` in
[`tenancy.md`](./tenancy.md), applied to a smaller key. Distinguishing the cases
would make the endpoint an **existence oracle**, and a barcode space is
enumerable — EAN-13 is thirteen digits with a published structure. Any
authenticated user of any tenant could walk it and learn, from the difference
between "not found" and "found, but not yours", which products another company
stocks: their range, their suppliers, their buying pattern, recovered from an
endpoint whose only job is to read a label.

The error reuses `VARIANT_NOT_FOUND` rather than adding a barcode-specific
member — clients already handle it, and the fact reported really is "no variant".
A second `barcodeNotFound()` guards the product half, a corrupted-data case
nothing in the catalog can reach, because "not found" is what the person holding
the box needs told.

## Inactive variants resolve

The lookup does **not** filter on `isActive`. Both flags are published and the
caller decides.

A retired variant still exists and its barcode still identifies it. "This is the
discontinued black, size 9" is a useful answer. "Not found" would send somebody
hunting for a catalog entry sitting in front of them, and the likely next move
is a duplicate — a second variant for the same item, same barcode, which the
partial unique index then refuses.

The refusal belongs where the operation is, not where the identification is:

| Attempted against an inactive variant | Answer |
|---|---|
| New stock movement | `VARIANT_INACTIVE`, 409 — [`inventory.md`](./inventory.md) |
| Sale line | `VARIANT_INACTIVE`, 409 — [`sales.md`](./sales.md) |
| Purchase order line | `VARIANT_INACTIVE`, 409 — [`purchasing.md`](./purchasing.md) |
| Goods coming back | allowed — a return undoes an old sale rather than making a new one |

The client uses the flags to disable the operational actions; the server refuses
independently, so a client that ignored them meets the 409.

## The partial index and the `$type` clause

Read this before changing anything about the query.

The uniqueness index on `product_variants` is **partial**:

```ts
{ company: 1, barcode: 1 },
{ unique: true, partialFilterExpression: { barcode: { $type: 'string' } } }
```

It has to be — a plain unique index would file every barcode-less variant under
the same missing key and let the second collide with the first, and `sparse`
would still index an explicit `null`. That argument lives in
[`catalog.md`](./catalog.md). Its consequence here is easy to miss:

> **A query uses a partial index only if it repeats the partial filter. The
> obvious predicate does not.**

MongoDB uses a partial index only when it can prove the query matches nothing
outside it, and it does **not** infer that from an equality predicate alone.
`{ barcode: '8901234567890' }` says nothing about the field's BSON type.

```ts
// WRONG — reads correctly, returns the right document, does not use the index.
this.variantModel.findOne({
  company: new Types.ObjectId(context.id),
  barcode,
});

// RIGHT — repeats the partial filter, so the index becomes eligible.
this.variantModel.findOne({
  company: new Types.ObjectId(context.id),
  barcode: { $eq: barcode, $type: 'string' },
});
```

Measured on a 3,000-variant collection, not assumed:

| Predicate | Index chosen | Keys examined | Docs examined |
|---|---|---|---|
| `{ company, barcode }` | `company_1_sku_1` | 1,500 | 1,500 |
| `{ company, barcode: { $eq, $type: 'string' } }` | `company_1_barcode_1` | 1 | 1 |

The fallback takes the tenant prefix it can use and scans the company's variants
for the rest. Nothing errors — the right document comes back, in the right
envelope. It is a full scan of the tenant wearing an index's clothes, and it
degrades in exact proportion to how well the shop is doing.

`{ barcode: { $exists: true } }` was tried and does **not** work: `$exists` is
not a type assertion, and the planner declines the index just the same.

Every functional test passes either way, which is the whole difficulty. So the
assertion is on the **query plan**, not on the answer:
[`barcode.e2e.spec.ts`](../src/modules/catalog/barcode.e2e.spec.ts) seeds a few
hundred variants, runs `.explain('executionStats')` over the real predicate and
requires `company_1_barcode_1` in the winning plan with at most one document
examined. It also asserts the **negative controls** — that the naive
`{ company, barcode }` and the `$exists` variant do *not* win that index — so
deleting the "redundant" `$type` clause fails the suite loudly rather than
quietly making every scan a tenant scan.
[`reports.e2e.spec.ts`](../src/modules/reports/reports.e2e.spec.ts) does the
same for the sales date indexes; between them they are the pattern for any
future index whose eligibility is not obvious.

## No new index was added

Deliberately. `{ company: 1, barcode: 1 }` already exists, already leads with the
tenant, and already covers this predicate exactly — once the predicate is
written to be eligible for it.

A second, non-partial copy would be a duplicate in everything but its filter:
the same keys, same order, same documents, plus a null key for every variant
without a barcode. It buys nothing, and costs a write on every variant insert
and update forever, RAM competing with the indexes that serve the list screens,
and a second place for the barcode rule to live. The fix for a partial index the
planner will not use is to fix the query.

Production runs `autoIndex: false`, so the Phase 4 index exists only where
`pnpm --filter @stocker/api sync:indexes` has been run. Phase 9 adds nothing new
to run — but a deployment that never ran it has a slow scanner and no error to
explain why.

## What the response deliberately omits

| Absent | Where it lives |
|---|---|
| brand, category | `GET /products/:id` |
| description, full image list | `GET /products/:id` |
| **stock** | `GET /inventory/variants/:variantId/positions` |

Brand and category are two more queries for two names nothing on the scan screen
acts on, and a lookup taking four round trips is one somebody stops using.
`primaryImage` stays — a picture is how a person confirms the scan hit the right
thing.

Stock is the important omission.

> **Availability is never served from this endpoint, and never from a cache.**

- **Different permission.** This route is `product:read`, which every role
  holds; availability is `inventory:read`. Folding a quantity in here would give
  stock visibility to anyone who can scan.
- **Different module.** [`catalog.md`](./catalog.md) holds that no catalog
  document carries a quantity in any form, and a quantity in a catalog
  *response* is the first step towards one in a catalog *document*.
- **The most volatile number in the system.** Two people scanning the same box
  thirty seconds apart can legitimately see different figures. A cached
  availability is a promise the shelf never agreed to.

The scan-result screen therefore makes two calls: this one to identify, then
`GET /inventory/variants/:variantId/positions` with the variant `id` it just
received. Identity is stable and cacheable; availability is neither.

## What a scanned code is not trusted to be

The value arrives from a camera pointed at whatever somebody put in front of it.
It is untrusted input in the strongest sense, and it goes into a database query.

`BarcodeParamDto` is a **class**, not `@Param('barcode') barcode: string`,
because the global `ValidationPipe` runs on a parameter whose declared type is a
class and does nothing for a bare string. That is what puts the scanner's input
through the same rules as a barcode typed into the variant form — the same
`BARCODE_PATTERN`, imported from the schema.

| Rule | Why |
|---|---|
| `@Transform(trimmed)` | a trailing newline from a hardware wedge is not part of the code |
| `@IsString()` `@IsNotEmpty()` | required, so a blank names the real rule rather than "must be a string" |
| `@MaxLength(64)` | bounds the work before any of it reaches the database |
| `@Matches(/^\d{6,64}$/)` | digits, and nothing else |

Operator injection is less defended against than **unrepresentable**: an Express
path segment is a string before it is anything else, and `$ne` cannot survive
`^\d{6,64}$`. The query-safety rules in [`catalog.md`](./catalog.md) still apply
— the filter is assembled field by field from validated properties, never spread
from a caller-supplied object.

A rejection is `400`, `VALIDATION_ERROR`, message `Validation failed`, with
`details[0].field === 'barcode'`. A malformed code and an unknown code are
**different answers**: `400` means "that is not a barcode", `404` means "that is
a barcode, and nothing here carries it".

## Symbologies

A closed list, because every enabled format is work the decoder does on every
frame:

| Symbology | Digits | Typically from |
|---|---|---|
| EAN-13 | 13 | retail, most of the world |
| EAN-8 | 8 | small retail packaging |
| UPC-A | 12 | retail, North America |
| UPC-E | 6–8 | compressed UPC on small packs |
| Code 128 | variable | cartons, logistics, in-house labels |
| Code 39 | variable | older in-house and industrial labels |
| ITF-14 | 14 | outer cases and shipping cartons |

QR, Aztec, PDF417 and DataMatrix are deliberately **off** — not because they
cannot be decoded, but because of what they carry. A QR code is a URL, a payment
string, a vCard or a couple of kilobytes of anything; a boarding pass is PDF417,
and so is a driving licence. Enabling them turns a stock scanner into a
general-purpose reader whose every result is a `400`, and invites a question a
product lookup should never have to answer.

### The honest limitation

`^\d{6,64}$` admits digits and nothing else. Code 128 and Code 39 are both
**alphanumeric**, and plenty of real cartons carry a label like `ABC-1024-B`.

The scanner reads it perfectly. The app then refuses it — *Invalid barcode* —
and **does not send it**: the pattern is shared with the API, so the request
would be a `400` regardless, and failing on the device is faster and clearer
than a round trip to be told the same thing.

Say plainly what this is — a catalog decision surfacing at the scanner, not a
scanner limitation. `BARCODE_PATTERN` governs what may be **stored**, and a
lookup can only find what the catalog would have accepted. Widening it is a
change to the catalog's rules, made once in the schema. What that costs, and
what it does not:

- **The partial index is unaffected.** It filters on `$type: 'string'`, which
  alphanumeric codes satisfy exactly as digits do. No migration, no re-index, no
  change to the `$type` clause.
- **The case question is not settled by widening the pattern**, and must be
  answered in the same change. Admit letters and `abc-1024` and `ABC-1024` are
  either two barcodes or one — decided *before* the first letter is stored,
  because normalising afterwards means rewriting a unique index's keys over live
  data. `articleNo` and `sku` are the precedent, but the case is weaker here: a
  barcode is a machine's string rather than a person's, and Code 39 is
  uppercase-only by construction while Code 128 is not.
- **Length is not the constraint.** 64 characters is generous for any linear
  symbology in use here.

## EAN-13 and UPC-A are not interchangeable

A second limitation, stated plainly because somebody will meet it. UPC-A is 12
digits and EAN-13 is 13; the same item is commonly `012345678905` in one
catalogue and `0012345678905` in another, the conventional relationship being a
leading zero.

> **No transformation is applied. None will be.**

A barcode recorded in one form will not resolve when the scanner reports the
other. That is the behaviour, and it is a choice:

- The convention is a convention, not a rule. UPC-E is a *compressed* form whose
  expansion is a real algorithm, ITF-14 prefixes a packaging-level digit, and a
  code a shop printed for itself answers to nothing at all.
- Every transformation the server invents is a **second key to search**, and two
  keys mean a scan can match two different variants. A wrong match is worse than
  no match: no match sends somebody to look, a wrong match puts the wrong price
  on a right-looking item and nobody checks.
- Normalisation would have to apply on the way **in** as well, or stored and
  searched values drift apart — a migration over existing barcodes and a rewrite
  of a unique index's keys, to fix what data entry avoids for free.

**The fix is data entry, not code:** record the barcode in the form the scanner
reports. Scan the item into the variant form rather than typing the digits
printed under the bars, and the stored value agrees with every future lookup.

If a company genuinely needs both forms, the shape that does not risk a wrong
match is a second **explicit** barcode per variant — an alternate-codes array
with its own partial unique index — every value recorded on purpose. That is a
catalog change, and it is not built.

## Guidance for future phases

- The route is `product:read` on the products controller. Do not invent a
  `scanner:*` permission for reading the catalog by a different key.
- **Any query against a partial index must repeat the partial filter.** Write
  the predicate, explain it, then assert the winning plan in a test.
- Never add an index to make a query fast that a correct predicate already makes
  fast.
- Keep availability out of catalog responses. Identity and quantity are
  different permissions, different modules and different lifetimes.
- A barcode is a string everywhere — schema, query, DTO, JSON, client.
- Widening `BARCODE_PATTERN` is a catalog decision. Settle case normalisation in
  the same change, before the first letter is stored.
- One `barcodeNotFound()` for every reason a lookup fails. Never add a code that
  tells a caller their barcode exists somewhere else.
