# Stocker

Multi-company inventory management for footwear shops: a NestJS + MongoDB API and an
Expo / React Native mobile app, in one pnpm workspace. The API is the single backend; a
web dashboard will call it later.

Project rules (roles, auth, catalog, purchasing, inventory) live in [`CLAUDE.md`](CLAUDE.md),
including the places where the code does not follow them yet.

---

## What exists

| Area              | API (`apps/api/src/modules`)                                                                                                        | Mobile (`apps/mobile`)                                            |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| **Auth**          | Company login (code + username + password), platform admin login, refresh (rotated, replay-checked), logout, `me`. No public sign-up. Rate limits. | Login and register screens, tokens in SecureStore                 |
| **Companies**     | Companies (created by `SUPER_ADMIN`), memberships with `ADMIN` / `MANAGER` / `STAFF` roles, per-request company context             | Company picker, members, company profile                          |
| **Authorization** | `authz` guards and permission decorators; every company-owned query scoped by `company`                                             | Screens and actions gated by role                                 |
| **Catalog**       | Brands, categories, products (article no., prices, images), variants (size, color, SKU, barcode)                                    | Product list and detail, brands, categories                       |
| **Inventory**     | Per-variant stock at `SHOP` and `GODOWN`; stock in/out, transfers, adjustments, returns; movement ledger; reorder policy; low stock | Inventory list, stock operations, movement history                |
| **Purchasing**    | Suppliers, purchase orders, partial and full receiving into stock                                                                   | Suppliers, POs, receiving                                         |
| **Sales**         | Customers, sales (draft → confirm → fulfil), returns                                                                                | Sales, customers                                                  |
| **Reports**       | Dashboard, sales / purchase / product / inventory reports, activity feed. Computed live, no rollups                                 | Overview dashboard and report screens                             |
| **Notifications** | Low-stock alerts, per-user preferences, Expo push tokens                                                                            | Notification inbox and settings                                   |
| **Audit**         | Audit log of important actions (who, which company, what, which request)                                                            | Audit history screens                                             |
| **Scanning**      | `GET /products/barcode/:code` lookup, rate limited                                                                                  | Camera barcode scanner                                            |
| **Offline**       | n/a                                                                                                                                 | Persisted read cache, connectivity states, writes blocked offline |
| **Health**        | `GET /health` (API + database status)                                                                                               | Connectivity check                                                |

Every stock change runs in a MongoDB transaction and writes an inventory movement in the
same transaction. Stock-changing operations are **never queued offline**: if the device
can't reach the API, the operation doesn't happen and the user is told before tapping.

Design notes per area: [`apps/api/docs/`](apps/api/docs) (start with
[`tenancy.md`](apps/api/docs/tenancy.md)) and [`apps/mobile/docs/`](apps/mobile/docs).

---

## Layout

```
stocker/
├─ apps/
│  ├─ api/        NestJS 11 + Mongoose 9 REST API
│  │  ├─ src/modules/   feature modules (auth, companies, catalog, inventory, ...)
│  │  ├─ src/scripts/   seeds, migrations, super-admin bootstrap
│  │  └─ docs/          design docs per area
│  └─ mobile/     Expo SDK 57 + Expo Router + NativeWind
│     ├─ app/           routes ((auth), (app), (app)/(tabs))
│     ├─ features/      vertical slices: API calls, hooks, wire-contract specs
│     ├─ components/    shared UI (ui, form, layout, feedback, overlay)
│     └─ lib/           API client, query cache, auth, network, theme
├─ docker-compose.yml   local MongoDB replica set
└─ CLAUDE.md            project rules
```

---

## Prerequisites

| Tool    | Version | Notes                                                       |
| ------- | ------- | ----------------------------------------------------------- |
| Node.js | ≥ 20.19 | required by Mongoose 9                                      |
| pnpm    | ≥ 10    | `corepack enable`. Never use npm in this repo.              |
| MongoDB | 8.x     | **must be a replica set** — Docker (below), local, or Atlas |

---

## Setup

```bash
pnpm install

cp apps/api/.env.example    apps/api/.env
cp apps/mobile/.env.example apps/mobile/.env
```

### Database

Stock operations use transactions, and MongoDB only allows transactions on a replica set.
The compose file runs a single-node replica set (`rs0`) and initiates it automatically:

```bash
docker compose up -d --wait
```

```
MONGODB_URI=mongodb://127.0.0.1:27017/stocker?replicaSet=rs0
```

Atlas clusters are replica sets already. A native local install has to be converted —
see [`apps/api/docs/inventory.md`](apps/api/docs/inventory.md#transaction-requirements--read-this-first).
Against a standalone mongod, the API boots and logs an error, then refuses every stock write.

### API secrets

`apps/api/.env` needs two different JWT secrets of at least 32 characters each. Generate
each one separately:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

The API refuses to boot if either is missing, too short, or both are the same.

### Product photos (optional)

Set `CLOUDINARY_URL` in `apps/api/.env` to the "API environment variable" from the
Cloudinary dashboard (`cloudinary://<api_key>:<api_secret>@<cloud_name>`). The API signs
uploads; the phone sends photos straight to Cloudinary. Without it, everything works except
adding photos, which says upload is not set up. See `apps/api/docs/catalog.md`.

### Mobile → API address

`EXPO_PUBLIC_API_URL` in `apps/mobile/.env` must be reachable from the device:

| Target             | Value                       |
| ------------------ | --------------------------- |
| iOS simulator, web | `http://localhost:3000`     |
| Android emulator   | `http://10.0.2.2:3000`      |
| Physical device    | `http://<your-LAN-IP>:3000` |

Restart the Expo server after changing it; the value is inlined at bundle time.

---

## Running

Two terminals:

```bash
pnpm dev:api        # NestJS on http://0.0.0.0:3000, watch mode
pnpm dev:mobile     # Expo dev server (press a / i / w, or scan with Expo Go)
```

Check the API:

```bash
curl http://localhost:3000/health
```

All other routes are under `/api/v1`. Company-scoped routes need an `X-Company-Id` header.

### First run: Step Enterprise

```bash
pnpm --filter @stocker/api seed:dev-company
```

Creates company **STEP** ("Step Enterprise") with users `admin01`, `manager01` and `staff01`,
all with the development password `StepDev2026` (override with `STOCKER_SEED_PASSWORD`). Sign in
on the app with company code `STEP`, a username and that password.

Optional sample data, in order:

```bash
pnpm --filter @stocker/api seed:catalog    -- STEP
pnpm --filter @stocker/api seed:inventory  -- STEP
pnpm --filter @stocker/api seed:purchasing -- STEP
pnpm --filter @stocker/api seed:sales      -- STEP
pnpm --filter @stocker/api seed:analytics  -- STEP
```

### Platform admin

There is no public sign-up. Companies (with their first `admin01`) are created by a
`SUPER_ADMIN`, and the first one is created from the shell:

```bash
pnpm --filter @stocker/api grant:super-admin -- platformadmin
```

That prints a generated password once (or uses `STOCKER_SUPER_ADMIN_PASSWORD`). Sign in via
**Platform admin login** in the app.

### Upgrading an existing database

Companies used to have a `slug` and users signed in by email. Convert once:

```bash
pnpm --filter @stocker/api migrate:company-identity
```

It turns slugs into codes (printed — tell each company theirs), gives every membership a
`<role><NN>` username, and makes the email index partial.

Variants gained a size type (BIG/SMALL) and a unique size + colour + size type per product:

```bash
pnpm --filter @stocker/api migrate:variant-size-type
```

It backfills BIG, reports variants missing size or colour, and lists any duplicates and stops
before building the index (nothing is deleted).

Purchase-order statuses were renamed (ORDERED → PENDING, PARTIALLY_RECEIVED → PARTIAL) and the
generic RETURN movement was split into SALES_RETURN / PURCHASE_RETURN:

```bash
pnpm --filter @stocker/api migrate:movement-types
```

Returns it cannot classify are reported, not guessed.

Scripts refuse to run when `NODE_ENV=production` unless explicitly overridden.

---

## Tests

```bash
pnpm --filter @stocker/api test
pnpm --filter @stocker/mobile test
```

API e2e suites drop their database when done, and refuse any database not named
`stocker_test*`. The non-transactional suites (auth, catalog, companies) use the dev
replica set on `27017`. The transactional suites (inventory, purchasing, sales,
notifications, reports, audit) default to a separate set on `27018` named `rstest`:

```bash
docker compose --profile test up -d --wait   # throwaway, data in tmpfs
```

Each one accepts an override, e.g. `INVENTORY_TEST_MONGODB_URI`.

---

## Workspace scripts

| Command           | Effect                              |
| ----------------- | ----------------------------------- |
| `pnpm dev:api`    | API in watch mode                   |
| `pnpm dev:mobile` | Expo dev server                     |
| `pnpm build`      | Build every app                     |
| `pnpm typecheck`  | Type-check every app                |
| `pnpm lint`       | Lint every app                      |
| `pnpm format`     | Prettier write across the workspace |

Target one app with `pnpm --filter @stocker/api …` or `pnpm --filter @stocker/mobile …`.

API maintenance scripts (`apps/api/package.json`): `sync:indexes` (run after deploys that add
indexes; production has `autoIndex` off), `migrate:phase3`, `migrate:phase12`.

---

## Architecture notes

**Monorepo.** pnpm workspace with `nodeLinker: hoisted`. Metro can't resolve pnpm's default
symlinked layout.

**API.** Modular NestJS. Config validated at boot (`src/config`). Every success is wrapped in
`{ success, data, timestamp, path }`; every error becomes
`{ success: false, error: { code, message, details? } }`. Money is stored as integer paise.

**Tenancy.** Every company-owned document carries `company`; the company-context guard
verifies membership on every scoped request. See [`tenancy.md`](apps/api/docs/tenancy.md).

**Mobile.** Expo Router file-based routing. Server state in TanStack Query (persisted for
offline reads), client state in Zustand. `features/*/wire-contract.spec.ts` pins the API
shapes the app depends on — update them whenever a contract changes.

**Design system.** Semantic colour tokens defined once in `apps/mobile/global.css` and used only
through NativeWind classes. Light and dark share token names. Contrast is checked against
WCAG 2.1 AA by `pnpm --filter @stocker/mobile check:contrast`.
