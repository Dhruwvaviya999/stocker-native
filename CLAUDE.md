# Stocker — project rules

Multi-company inventory SaaS for footwear shops. This repo is the single backend
(`apps/api`, NestJS + MongoDB) and the mobile app (`apps/mobile`, Expo). A future web
dashboard will call this API, so the domain rules below are binding for both apps.

## Tooling

- pnpm only. Never npm or yarn. Run `pnpm typecheck` and `pnpm lint` before calling work done.
- MongoDB must be a replica set (stock writes use transactions). `docker compose up -d --wait`.

## Multi-tenancy

- Every business record carries `company` (ObjectId, ref `Company`) and every query is scoped by it.
- Company `code` is for display and login only. Never use it as a foreign key.

## Roles

- Platform: `SUPER_ADMIN`. No company. Manages companies and onboarding.
- Company:
  - `ADMIN`: products, suppliers, users, inventory, reports, settings.
  - `MANAGER`: stock, create POs, receive stock, sales, transfers, view reports. No company settings.
  - `STAFF`: view inventory, search products, create sales, update stock. No users, no settings.

## Auth

- Company users log in with Company Code + Username + Password.
- Usernames are generated per role: `admin01`, `admin02`, `manager01`, `staff01`, ...
  Unique per company, not globally.
- Super Admin has a separate login.
- No public self-registration. Users are created by an ADMIN; companies by SUPER_ADMIN.

## Locations

- Only `SHOP` and `GODOWN`. Never add more. Transfers only between those two.

## Catalog

- Product: `articleNo`, `articleName`, brand, category, selling price, default purchase price.
- Variant: `size` (string), `color`, `sizeType` (enum `BIG | SMALL`, default `BIG`), min stock.
- `size + color + sizeType` identify a variant: unique per (company, product, size, color, sizeType).
- Never add a `sizeNumber` field.

## Purchasing

- PO statuses: `DRAFT`, `PENDING`, `PARTIAL`, `RECEIVED`, `CANCELLED`.
- Pending qty = `orderedQty - receivedQty`. Always computed, never stored.

## Inventory

- Every stock change creates an inventory movement, in the same transaction.
- Movement types: `PURCHASE`, `SALE`, `TRANSFER_IN`, `TRANSFER_OUT`, `ADJUSTMENT`,
  `PURCHASE_RETURN`, `SALES_RETURN`.
- The movement ledger is the source of truth for stock history.

## UI

- Mobile-first. Dark theme with red accents. Light and dark mode both supported.
- Colours only via the semantic tokens in `apps/mobile/global.css` (NativeWind classes).

## Development

- Reuse existing components (`apps/mobile/components/*`) before writing new ones.
- Follow the existing folder structure: API feature modules in `apps/api/src/modules/<feature>`,
  mobile vertical slices in `apps/mobile/features/<feature>`, routes in `apps/mobile/app`.
- Don't rebuild or rewrite files unnecessarily. Make the smallest change that does the job.
- Keep API and mobile wire contracts in sync. When an API response or request shape changes,
  update the mobile types and the `wire-contract.spec.ts` files in `apps/mobile/features/*`.

## Known gaps — code does NOT follow these rules yet

Upcoming tasks will fix these. Until then, don't build new work on top of the old behaviour.

- **Login**: email + password (`auth/dto/login.dto.ts`); users have globally unique emails and
  join companies through `CompanyMembership`. No usernames, no generated `admin01` style names.
- **Self-registration**: `POST /auth/register` and the mobile `(auth)/register.tsx` screen exist.
- **Super Admin login**: not separate. `SUPER_ADMIN` is a `globalRole` on a normal user.
- **Company code**: none. `Company` has a unique lowercase `slug` instead.
- **sizeType**: not on `ProductVariant`. `size` and `color` are optional.
- **Variant uniqueness**: indexes are (company, sku) and (company, barcode) only. No unique
  (company, product, size, color, sizeType) index.
- **Min stock**: lives on `Inventory` per location (`reorderPoint` / `reorderTarget`), not on the variant.
- **PO statuses**: code uses `ORDERED` and `PARTIALLY_RECEIVED` instead of `PENDING` and `PARTIAL`.
- **Return movements**: single `RETURN` type (sales returns only). No `PURCHASE_RETURN` or
  `SALES_RETURN`; purchase returns don't exist.
- **Theme**: primary accent is blue in `global.css`, not red.
