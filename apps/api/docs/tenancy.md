# Multi-tenancy and authorization

This is the contract every future module must follow. Read it before adding
Products, Inventory, Suppliers, Purchases, Sales or Reports.

## The rule

> **Any company-owned entity must carry a `company` reference, and every read
> and write must be scoped to a verified company context.**

Not "should". A query that omits the company filter is a cross-tenant data leak,
and it will not announce itself — it returns plausible-looking rows.

## The two role axes

They are separate on purpose and must not be conflated.

| | Stored on | Values | Answers |
|---|---|---|---|
| **Global role** | `User.globalRole` | `SUPER_ADMIN`, `MEMBER` | What are you on the platform? |
| **Company role** | `CompanyMembership.role` | `ADMIN`, `MANAGER`, `STAFF` | What are you *inside one company*? |

A user who belongs to two companies has two memberships and can hold a different
role in each. That is why company authority cannot live on the user — there
would be no single correct value to store.

`SUPER_ADMIN` is **not** a company role. It is not offered in the role selector,
it is not assignable through any endpoint, and it is not a blanket bypass of
membership checks. See "SUPER_ADMIN" below.

## Request pipeline

```
Request
   │
   ├─ JwtAuthGuard          verifies the access token, loads the user from Mongo
   │                        → request.user
   │
   ├─ CompanyContextGuard   reads the claimed company id, verifies it
   │                        → request.authz = { user, company?, permissions }
   │
   ├─ PermissionsGuard      enforces @RequirePermissions(...)
   │
   └─ Controller            receives a VERIFIED CompanyContext
        │
        └─ Service          filters every query on context.id
```

Guard order is set by module import order in `app.module.ts`
(`AuthModule` then `AuthzModule`). Reordering them breaks the chain silently.

## Where the company id comes from

Two sources, chosen explicitly per route — never guessed:

| Route shape | Source | Declared with |
|---|---|---|
| `/companies/:companyId/...` | path parameter | `@CompanyFromParam('companyId')` |
| `/products`, `/inventory`, … | `X-Company-Id` header | nothing (the default) |

Either way the value is only a **claim**. `CompanyContextGuard` verifies:

1. the id is a well-formed ObjectId
2. the company exists
3. the caller has a membership in it
4. the company is active
5. that membership is active

A claim failing any step never becomes a context. **A client may send any company
id it likes; naming a company grants nothing.**

## Writing a company-scoped module

```ts
// 1. The schema carries the tenant.
@Schema({ timestamps: true, collection: 'products' })
export class Product {
  @Prop({ type: Types.ObjectId, ref: 'Company', required: true, index: true })
  company: Types.ObjectId;
  // ...
}

// Compound index, tenant first — every query filters on it.
ProductSchema.index({ company: 1, sku: 1 }, { unique: true });

// 2. The controller declares what it needs and takes the verified context.
@Controller('products')
export class ProductsController {
  @RequirePermissions('product:read')
  @Get()
  list(@CurrentCompany() company: CompanyContext): Promise<ProductView[]> {
    return this.productsService.list(company);
  }
}

// 3. The service takes a CompanyContext — never a bare string id.
async list(context: CompanyContext): Promise<ProductView[]> {
  return this.productModel.find({ company: new Types.ObjectId(context.id) }).exec();
}
```

### The one habit that matters

Services take a `CompanyContext`, **not** a `companyId: string`.

A string can be anything — a value off the request body, a parameter someone
forgot to check. A `CompanyContext` can only have come from the guard, so a
service that accepts one cannot be called with an unverified tenant. The type
system does the remembering.

Applies to single-document reads too. Never:

```ts
this.productModel.findById(id)                                   // ← WRONG
```

Always:

```ts
this.productModel.findOne({ _id: id, company: new Types.ObjectId(context.id) })
```

A foreign id then reads as "not found here" rather than reaching across the
boundary. `MembershipsService.findMemberOrThrow` is the reference implementation.

## Permissions

All in `modules/authz/permissions.ts`. Nothing anywhere checks a role by hand.

- Add a permission to the `PERMISSIONS` array.
- Grant it in the role matrix (`STAFF_PERMISSIONS` → `MANAGER_PERMISSIONS` →
  `ADMIN_PERMISSIONS`, each building on the last).
- Declare it on the route with `@RequirePermissions('thing:action')`.

Permissions are resolved **per request from the database**, never carried in the
JWT. A demotion or a revoked membership takes effect on the caller's very next
request. The JWT holds only `sub`.

`/auth/me` returns the caller's permissions so the UI can hide actions that would
be refused. That is a rendering convenience and **never** an authorization
decision — the server recomputes and enforces the same set on every request.

## SUPER_ADMIN

Deliberately narrow. A `SUPER_ADMIN` acting on a company they are not a member
of gets exactly two permissions (`SUPER_ADMIN_COMPANY_PERMISSIONS`):

- `company:read` — support must be able to confirm a company exists and its state
- `company:manage_users` — a company that lost its last admin would otherwise be
  permanently unadministrable. That includes resetting a member's password (see
  "Company identity and login"): the way back in for a company whose only ADMIN
  forgot theirs

Everything else is absent by design. A `SUPER_ADMIN` **cannot** edit a company's
details, and when the inventory modules arrive they will **not** be readable this
way. A platform operator has no business reading a tenant's commercial data.

To do more, give them a real membership — which is visible to that company's
administrators in the member list, rather than being an invisible backdoor.

Do not add a `if (globalRole === SUPER_ADMIN) return true` shortcut to a guard.
That is the hidden backdoor this design exists to avoid.

## Errors

There is no "company not found" for a company the caller cannot see. An unknown
id, a real company they do not belong to, and a revoked membership all answer
`COMPANY_ACCESS_DENIED`. Distinguishing them would turn the company id into an
oracle for probing which tenants exist.

`COMPANY_NOT_FOUND` is reserved for platform operations, where a `SUPER_ADMIN` is
already entitled to know.

## Bootstrap

`SUPER_ADMIN` is not grantable over the API by anything, and there is no public
registration. A new deployment therefore has nobody who can create the first
company. Close that loop from the shell:

```bash
# 1. create (or promote) a platform account; prints a generated password
#    unless STOCKER_SUPER_ADMIN_PASSWORD is set
pnpm --filter @stocker/api grant:super-admin -- platformadmin

# 2. sign in with POST /api/v1/auth/platform/login { identifier, password }
#    (or "Platform admin login" in the app), then
#    POST /api/v1/companies { name, code, admin: { name, password, email? } }
#    which creates the company AND its first ADMIN, username admin01.
```

## Company identity and login

- `Company.code` (e.g. `STEP`) is uppercase, unique, and used for display and
  login only. Every reference to a company is its `_id`.
- Usernames live on `CompanyMembership`, unique per company, generated from the
  role as `<role><NN>` (`admin01`, `manager01`, `staff02`) by
  `CompanyUsersService` using the shared sequence counter. They are never
  reused and never renamed on a role change.
- Company login is company code + username + password
  (`POST /api/v1/auth/login`). Failures: `AUTH_COMPANY_NOT_FOUND`,
  `AUTH_COMPANY_INACTIVE`, `AUTH_INVALID_CREDENTIALS` (unknown username and wrong
  password are indistinguishable), `AUTH_ACCOUNT_DISABLED` (user or membership
  inactive).
- The password belongs to the user, not the membership. A company ADMIN may
  reset a member's password only when that account belongs to no other company
  and is not a platform account; otherwise one tenant's admin could take over
  the person's access to another tenant.
- A `SUPER_ADMIN` may reset any non-platform member's password inside an
  **active** company, through the same route
  (`POST /api/v1/companies/:companyId/members/:membershipId/password`),
  including an account shared with another company: platform authority already
  covers the whole account, so it is the only way such an account can be reset.
  A suspended company answers `COMPANY_INACTIVE` to the platform as well, and a
  platform account is never reset through a company by anyone. "The platform"
  means a `SUPER_ADMIN` with NO membership in that company; one who is a member
  there acts as that member, under the company's rules. A platform reset is
  marked as the platform's in the `MEMBER_PASSWORD_RESET` record: the summary
  reads "Platform administrator reset the password of …" and the metadata
  carries `byPlatform: true`. For a shared account the same record is written
  in EVERY company the account belongs to, each in its own terms (its
  membership, its username) and without naming the company the reset went
  through, because the new password and the ended sessions reach all of them.
- Upgrading an existing database: `pnpm --filter @stocker/api migrate:company-identity`.

The trust boundary is shell access to the server, not the API.

Upgrading a Phase 2 database: `pnpm --filter @stocker/api migrate:phase3`.
