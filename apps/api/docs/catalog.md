# Catalog architecture

Phase 4. Categories, brands, products and variants — the identity layer the
inventory engine (Phase 5) will reference.

Read [`tenancy.md`](./tenancy.md) first. Everything here is a company-owned
entity and follows those rules without exception.

## The Phase 4 / Phase 5 boundary

> **No document in this module holds a quantity.**

Not `stock`, not `quantity`, not `currentStock`, not `availableQuantity`, in any
form, on either `Product` or `ProductVariant`.

This is a boundary, not a preference:

- A product says what a thing **is**. How many exist is a different question
  that changes on a completely different schedule.
- A quantity here would make every stock movement a write to the catalog,
  turning the product document into a contention point.
- It would destroy the audit trail an inventory ledger exists to provide — you
  would know the current number and nothing about how it got there.

Phase 5 will add its own collections, referencing
`{ company, product, variant }`. A test asserts the absence of those field names
so the boundary cannot erode by accident.

## Models

```
Company
  ├── Category      name unique per company
  ├── Brand         name unique per company
  └── Product       articleNo unique per company
        └── ProductVariant   sku unique per company, barcode unique where present
```

### Why variants are their own collection

They are not a subdocument array on `Product`, and the deciding factor is
uniqueness.

A unique index over an array path is **multikey**. Every product whose variants
have no barcode would generate the same `null` key, and the second such product
would collide with the first. `sparse` does not fix it — the array still
produces a key. So enforcing "barcode unique where present" at the database
level, which [`§45`] requires, is not achievable with subdocuments.

A partial unique index on a real collection has none of that trouble:

```ts
{ company: 1, barcode: 1 }, { unique: true, partialFilterExpression: { barcode: { $type: 'string' } } }
```

The second reason is Phase 5. A stock movement needs to name an exact variant,
and that name must be a stable `_id` — never a derived string like
`size + color`, which changes the moment somebody corrects a typo in a colour
name and silently orphans the history.

`company` is denormalised onto the variant so every variant query is
tenant-scoped on its own, and so the company-wide uniqueness indexes work.

### Article number vs SKU vs barcode

Three different things. Do not conflate them.

| | Identifies | Scope | Required | Source |
|---|---|---|---|---|
| **articleNo** | the product | unique per company | yes | you |
| **sku** | one variant | unique per company | yes (generated if omitted) | you |
| **barcode** | one variant | unique per company **where present** | no | usually the manufacturer |

- `articleNo` and `sku` are normalised to **UPPERCASE**. They are identifiers,
  not prose — `air-1024` and `AIR-1024` are the same article to everyone who
  works here, and one canonical form is what lets a plain unique index enforce
  that.
- `sku` is required because a variant that cannot be named cannot be picked,
  counted or reconciled. When omitted it is generated as
  `ARTICLENO-SIZE-COLOR` (`AIR-1024-8-DARK-BLUE`), falling back to a positional
  suffix when there are no attributes to use.
- `barcode` is optional because plenty of stock arrives unlabelled, and forcing
  a made-up barcode would put junk in the one field a scanner trusts. It is
  stored **absent**, never `null` — the partial index depends on that.
- Barcode validation is `^\d{6,64}$`: permissive enough for EAN-8/13, UPC-A/E,
  ITF-14 and the codes a shop prints for itself. No check-digit verification,
  which would reject the latter.

Phase 8's scanner will look up `{ company, barcode }` and land on exactly one
variant.

## Money

> **Every monetary value is an integer number of paise. Never a float.**

```
₹199.50  ->  19950
₹4,999   ->  499900
```

`0.1 + 0.2` is `0.30000000000000004`. A catalog that adds prices in floats will
eventually show a total that is one paisa wrong, and rounding at the display
layer does not fix a value that was already wrong when stored.

Field names carry the unit — `baseSellingPricePaise`, not `baseSellingPrice` —
so a value in the wrong scale is visible at the call site rather than three
layers down. Bounds and helpers live in [`common/money.ts`](../src/common/money.ts).

The mobile client mirrors this: it receives paise, formats for display, and
converts back on input. It never sends rupees.

### Variant price overrides

`sellingPriceOverridePaise` and `purchasePriceOverridePaise` are **optional**.
Absent means "inherit the product's base price", which is the common case —
overriding is for the size that costs more, not for every row. Absent rather
than a copy, so a price change on the product reaches every variant that never
asked to differ.

The API returns `effectiveSellingPricePaise` / `effectivePurchasePricePaise`
with the override already applied. Clients must use those rather than computing
`override ?? base` themselves — one forgotten `??` is a wrong price on a receipt.

## Delete policy

> **DELETE means deactivate. Nothing in the catalog is ever removed by the API.**

| Route | Effect |
|---|---|
| `DELETE /products/:id` | `isActive = false` |
| `DELETE /categories/:id` | `isActive = false` |
| `DELETE /brands/:id` | `isActive = false` |
| `DELETE /products/:id/variants/:variantId` | `isActive = false` |
| `PATCH  /...:id/status` | sets `isActive` either way |

A catalog record that has ever been sold or counted must keep resolving for the
records that point at it. `DELETE` exists because clients expect the verb;
`PATCH /:id/status` exists because reactivating needs a way to say so. They are
the same operation.

An **inactive category or brand cannot be assigned to a product** — filing a new
product under a retired category would undo the retirement. Products already
filed under it keep their reference; deactivation is not deletion.

## Permissions

Added to the central matrix in
[`authz/permissions.ts`](../src/modules/authz/permissions.ts). Nothing checks a
role by hand.

| | STAFF | MANAGER | ADMIN |
|---|:---:|:---:|:---:|
| `category:read` `brand:read` `product:read` | ✓ | ✓ | ✓ |
| `category:create` `category:update` | | ✓ | ✓ |
| `brand:create` `brand:update` | | ✓ | ✓ |
| `product:create` `product:update` | | ✓ | ✓ |
| `category:delete` `brand:delete` `product:delete` | | | ✓ |

STAFF reads the catalog to do the job — sells from it, counts against it — but
does not shape it. MANAGER owns it day to day. Deleting stays with ADMIN because
it is the one catalog action that can orphan history.

## Query safety

User-controlled query parameters never reach a Mongoose filter as an object.

- Filters are assembled **field by field** from validated DTO properties. A
  value arriving as `{"$ne": null}` and spread into a filter stops meaning
  "match this" and starts meaning "match everything" — which, on a tenant-scoped
  collection, returns another company's rows.
- Search terms are escaped with `escapeRegex` before reaching a regex. Otherwise
  `.*` matches the whole catalog and `(a+)+$` is a catastrophic-backtracking
  denial of service.
- `sort` is an **enum**, resolved through an allowlist map. A caller can neither
  sort by an unexposed field nor smuggle an operator into the sort spec.
- `limit` is capped at 100 by the validator. An unbounded page size is a DoS
  against both the database and the client rendering the result.

See [`common/query-safety.ts`](../src/common/query-safety.ts).

### How search works

`GET /products?search=` matches article number, article name, brand name,
category name, variant SKU and variant barcode.

Brand, category and variant names live in other collections. Rather than an
aggregation `$lookup` — which complicates the paired count query and cannot use
the product indexes as directly — the term is resolved to ids against those
small indexed collections first, then fed into one indexed product query. Three
cheap queries instead of one expensive pipeline.

A regex `contains` is deliberate. A MongoDB **text index** would be faster on a
very large catalog but cannot match the middle of a word, and search-as-you-type
on an article number is exactly that. If a catalog outgrows this, adding a text
index alongside is the upgrade — not replacing the regex.

## Pagination

List endpoints return `{ items, meta }` **inside** the standard success
envelope — one envelope for the whole API.

```json
{ "success": true,
  "data": { "items": [...],
            "meta": { "page": 1, "limit": 20, "total": 57, "totalPages": 3, "hasMore": true } },
  "timestamp": "...", "path": "..." }
```

Every sort spec ends with `_id` as a tiebreaker. Without it, two products with
the same name come back in a different order on each request, and a paginated
list will show one twice and skip the other. Deterministic ordering is a
correctness requirement for pagination, not a nicety.

## Images

`Product.images` holds **references, not bytes**. Binary data never goes in
MongoDB — a list query would drag megabytes it does not need.

```ts
{ url, alt?, width?, height?, storageKey? }
```

`width`/`height` let a client reserve layout space before the bytes arrive, so a
product row does not reflow when its image loads. `storageKey` is the provider's
own handle (an S3 key, a Cloudinary public id); it is nullable because a
development URL may not have one, and it exists now so that adding a real
provider is populating a field rather than migrating a schema. It is never
published to clients — a client that used it would couple to the provider.

### Uploading photos

Photos go **straight from the phone to Cloudinary**; the API only signs.

```
POST /api/v1/products/image-uploads     product:update   (ADMIN, MANAGER)
```

1. The client asks for a ticket: `{ uploadUrl, fileField, fields, storageKey }`.
2. It POSTs the photo to `uploadUrl` as multipart, with `fields` verbatim and the
   file under `fileField`.
3. It saves the returned `secure_url` (plus `width`/`height`) on the product through
   the ordinary create/update, with the ticket's `storageKey`.

What the signature fixes, so a client cannot change it: the key
(`stocker/<companyId>/products/<random id>`, chosen by the server), the formats
(`jpg,png,webp`) and an incoming size cap (longest side 1600 px). Cloudinary refuses a
signature older than an hour. The API secret never leaves the server.

- Configured by `CLOUDINARY_URL` (`cloudinary://<api_key>:<api_secret>@<cloud_name>`).
  Unset: `503 IMAGE_UPLOAD_NOT_CONFIGURED`; image URLs still save.
- Rate limited (`imageUpload`, 120 an hour per address): each ticket spends storage quota.
- `images` on update replaces the list. Because clients never see `storageKey`, an image
  resent without one keeps the key already stored for the same URL.
- An image change is audited as `PRODUCT_UPDATED` with `images` in `changed`.
- Removing an image from a product does not delete the file from Cloudinary yet.

## Indexes

`DatabaseModule` sets `autoIndex: false` in production, so **these are not
created automatically there**. After deploying Phase 4, run:

```bash
pnpm --filter @stocker/api sync:indexes
```

It calls `syncIndexes()` on every catalog model and prints what it created. Safe
to re-run.

| Collection | Index | Serves |
|---|---|---|
| `categories` | `{company, nameLower}` **unique** | the uniqueness rule |
| | `{company, isActive, name}` | the picker |
| `brands` | `{company, nameLower}` **unique** | the uniqueness rule |
| | `{company, isActive, name}` | the picker |
| `products` | `{company, articleNo}` **unique** | the uniqueness rule |
| | `{company, createdAt}` | default listing, newest/oldest sorts |
| | `{company, isActive, articleName}` | status filter, name sort |
| | `{company, brand}` | brand filter |
| | `{company, category}` | category filter |
| | `{company, baseSellingPricePaise}` | price sort and range filter |
| `product_variants` | `{company, sku}` **unique** | the uniqueness rule |
| | `{company, barcode}` **unique partial** | uniqueness among variants that have one |
| | `{product, createdAt}` | loading a product's variants |
| | `{company, isActive}` | catalog-wide variant search |

Only the selling price is indexed — it is what the list sorts and filters on,
while the purchase price is an internal figure nothing pages by. An index that
serves no query is pure write cost.

## Development data

```bash
pnpm --filter @stocker/api seed:catalog -- <company-code>
```

Creates sample categories, brands, products and variants for one company. It
**refuses to run** if that company already has products, so it cannot overwrite
real development data. Nothing is fabricated in a database without the command
being typed.

## Variant identity: size, colour, size type

- Every NEW variant needs `size` and `color`; `sizeType` is `BIG` (default) or `SMALL`.
- Stored normalised: size trimmed and UPPERCASE (`uk 9` → `UK 9`), colour trimmed and
  Title Case (`black ` → `Black`, `navy/white` → `Navy/White`).
- `size + color + sizeType` is unique per product: the partial unique index `variant_identity`
  on `(company, product, size, color, sizeType)`. A clash answers `409 VARIANT_ALREADY_EXISTS`.
  SKU and barcode uniqueness are unchanged.
- Generated SKUs append `-SMALL` for SMALL variants; BIG SKUs are as before.
- Variants created before size/colour were required still load. Editing one requires both.
- `GET /products?sizeType=` and `GET /inventory?sizeType=` filter by size type; a legacy variant
  with no stored size type counts as BIG.
- **Min stock** is not a variant field. It is the inventory reorder policy's `reorderPoint`,
  per location (quantity ≤ reorderPoint ⇒ LOW). See [`notifications.md`](./notifications.md).
- Existing databases: `pnpm --filter @stocker/api migrate:variant-size-type` backfills `BIG`,
  reports variants missing size/colour, lists duplicates and stops if any exist, otherwise
  normalises and builds the index. Idempotent.

## Guidance for future phases

- Any new company-owned entity carries `company` and follows
  [`tenancy.md`](./tenancy.md). Services take a `CompanyContext`, never a
  company id string.
- Reference a variant by its `_id`, never by `size + color`.
- Money is paise. Name the field `...Paise`.
- Keep quantities out of the catalog.
- Add permissions to the central matrix; never check a role inline.
