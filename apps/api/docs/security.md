# Security

What protects this application, what does not, and what is deliberately left
undone. Phase 11.

> This document describes controls and their limits. It does not claim the
> system is secure. Several sections below say plainly where a control stops
> working — those are the parts worth reading twice.

---

## 1. Defence in depth, concretely

No single layer is trusted. A request that reaches a stock movement has passed
through six independent checks, each of which would refuse it on its own:

```
JwtAuthGuard          who is calling — signature, then the user reloaded from the DB
CompanyContextGuard   which company, verified: exists, active, membership, active membership
PermissionsGuard      is that role enough for THIS route
ValidationPipe        is the payload well formed, whitelisted, bounded
Service layer         does this object belong to that company
MongoDB filter        every query carries the company as a field
```

The last two matter most and are the easiest to forget. A controller being
guarded does not make its service safe: every service method takes a verified
`CompanyContext` and every query names the company, so a helper called from
somewhere new cannot quietly skip the tenant boundary.

---

## 2. Authentication

### Passwords

| rule | value | why |
| --- | --- | --- |
| minimum length | 8 characters | floor |
| composition | required **below 16 characters** | variety only where length is short |
| passphrase threshold | 16 characters | length alone is enough above it |
| maximum | **72 bytes** | bcrypt's hard limit |
| hashing | bcrypt, cost from `BCRYPT_ROUNDS` (10–15, default 12) | validated at boot |

Two things changed in Phase 11 and both were real defects:

- **bcrypt truncates at 72 bytes.** The previous rule allowed 128 *characters*,
  so a longer passphrase was silently cut and two passwords sharing their first
  72 bytes were the same password. The limit is now counted in bytes — a
  passphrase with accented characters reaches it sooner than its length
  suggests — and a longer one is rejected with a message that says why.
- **Composition rules rejected the strongest passwords.** `Passw0rd` passed and
  `correct horse battery staple` did not. NIST SP 800-63B has advised against
  composition rules for years for exactly this reason. Variety is now required
  only below sixteen characters.

Passwords are never logged, never returned, and never compared outside
`PasswordService`. `login` is presence-only — an account created under an older
policy must still be able to sign in, and echoing the current policy at a login
form publishes it.

### Sign-in

- One error for both "no such email" and "wrong password". A caller cannot tell
  them apart.
- A miss is compared against a **dummy hash generated at construction from
  random bytes**, so a missing account costs the same time as a wrong password.
  Without it the timing difference alone enumerates registered addresses.
- `isActive` is checked **after** the password verifies. Reporting a disabled
  account to somebody who has not proved they own it would turn the route into
  an oracle.

### Tokens

| | access | refresh |
| --- | --- | --- |
| lifetime | 15 minutes | 30 days |
| signing key | `JWT_ACCESS_SECRET` | `JWT_REFRESH_SECRET` — **must differ** |
| claims | `sub` only | `sub`, `jti`, `family` |
| storage | not stored | **hashed** in `refresh_tokens` |
| travels in | `Authorization` header | request body |

Boot fails if the two secrets are equal. With one key a refresh token would
verify as an access token, so a stolen long-lived token could be replayed at
every protected endpoint. There is a test that presents a refresh token as a
bearer token and expects 401.

The access token carries **only** `sub`. No role, no company, no permission — so
a revoked membership or a demotion takes effect on the very next request rather
than when the token expires. The cost is one indexed user lookup per request;
the benefit is that authorisation is never stale.

### Refresh rotation and replay

```
present token A
  -> conditional update: revoke A only if it is still live
  -> issue B, record A.replacedBy = hash(B)
  -> return B

present A again (a replay)
  -> the conditional update matches nothing
  -> the token IS known, so the whole FAMILY is revoked
  -> both parties must sign in again
```

The revocation is a single `findOneAndUpdate`, so two requests racing with the
same token cannot both win — the loser is treated as a replay. Family burning is
deliberate: when a token is replayed we cannot tell which party is the attacker,
so neither keeps the session.

Logout revokes idempotently: an unknown, expired or already-revoked token
answers 200, because signing out must work offline and with a dead session.

---

## 3. Authorization

### Model

Two independent sources, never confused:

```
GLOBAL_ROLE_PERMISSIONS    from User.globalRole      — platform authority
COMPANY_ROLE_PERMISSIONS   from CompanyMembership    — authority in ONE company
```

Permissions are resolved per request from the database. Every endpoint declares
what it needs with `@RequirePermissions(...)`; nothing anywhere checks a role by
hand.

### The matrix, in one line each

| role | holds |
| --- | --- |
| **STAFF** | reads the catalog; reads and moves stock in and out; sells end to end (create, confirm, fulfil); reads suppliers and orders; the operational reports |
| **MANAGER** | everything STAFF has, plus catalog authoring, the supervisory stock acts (adjust, transfer, return), purchasing end to end including receiving, sale cancel and return, and the commercial reports |
| **ADMIN** | everything MANAGER has, plus company settings, member administration and the destructive (deactivating) operations |
| **SUPER_ADMIN** | `platform:company_create`, `platform:company_list` — and inside a company they are not a member of, **only** `company:read` and `company:manage_users` |

Deliberate asymmetries, each of which was a decision rather than an oversight:

- STAFF has `inventory:stock_in` but **not** `purchase:receive`. Booking loose
  stock in by hand is shop-floor work; receiving a purchase order also settles a
  commercial document and closes it.
- MANAGER has no `company:manage_users`. A manager who could edit memberships
  could promote themselves to ADMIN.
- STAFF can fulfil a sale but cannot cancel or return one. Making a sale is the
  job; undoing one reverses what the business told a customer.

### SUPER_ADMIN is not a tenant bypass

This is the one deliberate crossing of the tenant boundary, and it is written as
an explicit two-item list rather than a bypass. A platform operator can confirm
a company exists and can restore an administrator to a company that has lost its
last one. That includes resetting any non-platform member's password inside an
**active** company: the only ADMIN's, and an account shared with another
company, which no company ADMIN may reset because that password opens the other
tenant too. A suspended company is closed to the platform as well, and every
company the account belongs to gets the reset in its audit trail, marked as the
platform's (`byPlatform: true`). A SUPER_ADMIN who holds a membership in the
company acts as that member there, under the company's rules.
They **cannot** read inventory, sales, purchasing, customers or any
report. To do more they need a real membership, which that company's
administrators can see in the member list.

### Failure messages disclose nothing

`PERMISSION_DENIED` never names the missing permission — naming it describes the
authorisation model to somebody probing it, and the caller cannot act on it
anyway. `COMPANY_ACCESS_DENIED` is identical for an unknown company, a real
company the caller has nothing to do with, and a malformed id.

---

## 4. Tenant isolation

The company a request acts on comes from one of two places and is **never
trusted as sent**:

- a path parameter, when a controller declares `@CompanyFromParam(...)`
- the `X-Company-Id` header otherwise

Either way `CompanyContextGuard` verifies: the id is well formed, the company
exists, it is active, the caller has a membership, and that membership is
active. A client may send any company id it likes; naming a company grants
nothing.

Below the guard, every service method takes the **verified** context and every
query carries `company` as a field. The Phase 11 audit checked all 22
`findById` / `findOne({_id})` call sites: the only unscoped ones are users,
refresh tokens and the company document itself, all of which are legitimately
not company-scoped.

Tested from the attacker's side in `src/security/security.e2e.spec.ts`: two full
tenants are built, and company A is made to reach for B's product, category,
brand, variant positions and member list, to mutate B's product, and to claim
B's id in the header. Every one is refused, and a company that exists answers
identically to one that does not.

---

## 5. Input validation

Global `ValidationPipe` with `whitelist`, `forbidNonWhitelisted` and
`transform`. An unknown property is a 400, not a silently stripped field — which
is why a `globalRole` smuggled into a registration body is rejected outright
rather than ignored.

| input | bound |
| --- | --- |
| page | integer ≥ 1 |
| limit | integer 1–**100**, capped by the validator |
| sort | free string, ≤ 64 chars, resolved through an **allow-list** |
| search | ≤ `MAX_SEARCH_LENGTH`, escaped before it reaches a regex |
| booleans | exactly `true` or `false`; everything else is a 400 |
| purchase / sale items | 1–`MAX_ORDER_ITEMS` / `MAX_SALE_ITEMS` |
| supplier contacts, product images, variants | explicit `@ArrayMaxSize` |
| request body | **256 KB** |
| URL | **4 KB** |

### Booleans

`?isActive=false` once meant "active". The global pipe runs with
`enableImplicitConversion: true`, which for a `Boolean`-typed property is a
truthy cast applied *before* any `@Transform` — so the string `'false'` became
`true`, validated cleanly, and returned exactly the wrong half of the catalog.

`BooleanQueryParam()` fixes it by declaring the transport type as `String` so
the implicit step is a harmless stringify. Phase 11 found this decorator
**duplicated in three modules**; it is now defined once in
`src/common/dto/query-transforms.ts`. Only `'true'` and `'false'` are accepted —
`'1'`, `'yes'`, `'TRUE'` and `''` are 400s, because guessing at them is how a
filter ends up meaning the opposite of what was typed.

---

## 6. MongoDB safety

Three layers.

1. **No request object ever reaches Mongoose.** Every filter is assembled field
   by field from validated DTO properties.
2. **Every user string that reaches a regex is escaped** (`escapeRegex`), and
   bounded in length. Without escaping, `.*` matches the whole catalog and
   `(a+)+$` is catastrophic backtracking. The security suite searches for `.*`,
   `(`, `[`, `\`, `^`, `$`, `(a+)+$` and asserts each returns zero rows — proof
   they were treated as literals.
3. **Property names that MongoDB would read as instructions are refused**
   (`PayloadGuardMiddleware`): any key starting with `$`, or containing `.`, in
   either the body or the query, is a 400.

Layer 3 was added because of something the audit actually found. A body of
`{"name": {"$ne": null}}` was answered **201, not 400**: implicit conversion
stringified the object to `"[object Object]"`, which satisfied `@IsString()`.
Nothing was injected — the operator never reached a query — but the request was
*accepted*, and the only thing between that payload and a filter was an accident
of coercion order. An accident is not a control.

The guard **rejects rather than strips**. Silently removing a key answers 200 to
a request the server did not honour, and a client cannot tell "applied" from
"quietly discarded". It walks iteratively with depth and node ceilings, so
deeply nested attacker JSON cannot overflow the stack or spend the event loop;
a payload too complex to inspect is refused, not passed.

Every `$in` built from user input is **bounded**: inventory search caps resolved
variants, and Phase 11 added the missing cap in the products service, where a
one-letter search could build an `$in` of thousands of ids.

---

## 7. Rate limiting

Opt-in per route, never global.

| route | limit | window | counts |
| --- | --- | --- | --- |
| `POST /auth/login`, `POST /auth/platform/login` (shared bucket) | 10 | 5 min | **failures only** |
| `POST /auth/refresh` | 30 | 5 min | all |
| `GET /products/barcode/:code` | 200 | 1 min | all |

Design decisions:

- **Keyed by address, never by email.** An email-keyed limit lets anybody lock
  any user out by guessing at their address ten times — trading a hard attack
  for a trivial one. There is no account lockout for the same reason.
- **Successful logins are refunded.** Six colleagues signing in correctly from
  one office address must not spend the budget between them. The guard spends up
  front so bcrypt is protected; the interceptor gives it back on success.
- **Registration is the mitigation for the one enumeration oracle this API
  keeps** (see §11).
- The guard runs **before** the handler, so a throttled request never reaches
  bcrypt or the database.
- 429 with `Retry-After`, and a body that names neither the policy nor the
  account.

> ### NOT A DISTRIBUTED LIMITER
>
> Counters live in one Node process. Two instances behind a load balancer each
> keep their own tally, so the effective limit is multiplied by the instance
> count, and a restart clears everything. Acceptable for a single-instance
> deployment; **must not** be relied on for a scaled one. A real one needs
> shared state, which is a deployment decision rather than a code change.

Memory is bounded: a fixed window (not sliding — a sliding window needs an
unbounded timestamp list per key, which is the exhaustion problem a limiter is
meant to prevent), a 10,000-key ceiling, and an amortised sweep.

`RATE_LIMIT_ENABLED=false` exists so the e2e suites can sign in freely. **The
API refuses to start with it disabled when `NODE_ENV=production`.**

---

## 8. HTTP and transport

Security headers, set on every response including failures:

```
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: no-referrer
Cross-Origin-Resource-Policy: same-origin
Strict-Transport-Security          PRODUCTION ONLY
X-Powered-By                       removed
```

Helmet was considered and not used. Its value is its defaults for an application
that serves HTML — a CSP, `X-XSS-Protection`, DNS prefetch control. This API
serves JSON to a React Native client: there is no document to protect and no
script to constrain, so a CSP on a JSON response is cargo cult. What remains
useful is short enough to write out and reason about.

HSTS is production-only on purpose. Sent from a development server on
`http://localhost` it would poison the developer's browser against every other
local service on that host, and survive restarts.

**CORS**: an explicit allow-list, with credentials enabled only when the list is
explicit. A wildcard disables credentials — and in production the API now
**refuses to start** with `CORS_ORIGINS=*`, where it previously only warned. A
warning in a log is exactly how a development default becomes a production one.

---

## 9. Logging and secrets

### What is logged

```
Request   [<id>] GET /api/v1/products 200 34ms
Error     [<id>] GET /api/v1/products/:id -> 404 PRODUCT_NOT_FOUND
```

The **route pattern**, never the URL — `/products/:id` groups, and a document id
is customer data with no reason to be in a log file. `/health` is silent unless
it fails. Anything slower than two seconds is logged at `warn`.

### What is never logged

Authorization headers, cookies, request bodies, response bodies, query strings,
passwords, tokens of either kind, `MONGODB_URI`, company ids, customer or sales
data.

Environment validation failures print **variable names and constraints only,
never values** — `MONGODB_URI` routinely embeds a password.

### Request ids

`X-Request-Id`, generated per attempt by the mobile client, echoed on every
response and included on every error body as `requestId`.

A client-supplied value is accepted **only** if it matches
`^[A-Za-z0-9_-]{8,64}$`. This is security-relevant: the value is printed
verbatim, so a newline would let a caller forge a log entry and an escape
sequence could rewrite the terminal of whoever reads the file. Anything else is
replaced with 16 random hex characters.

The id is assigned in **middleware**, not an interceptor, so a request rejected
by body-parser still has one — those are exactly the failures that need
correlating.

### Errors

One conversion point (`AllExceptionsFilter`) from any thrown value to the public
envelope. A 5xx becomes a fixed generic message; a Mongo duplicate-key error
reports **field names only**, never the conflicting values. No stack trace,
driver message, collection name, file path or environment variable reaches a
client, in any environment. Asserted directly in the security suite.

---

## 10. Mobile

### Storage

| | where | why |
| --- | --- | --- |
| access token | **SecureStore** | platform keychain |
| refresh token | **SecureStore** | platform keychain |
| session snapshot (profile, memberships, permissions) | AsyncStorage | not a credential; grants nothing |
| active company id | SecureStore | a remembered preference |
| query cache | AsyncStorage, company-scoped | see below |

Tokens are never in AsyncStorage, the query cache, Zustand, route parameters,
URLs or logs — asserted by tests that write a token and then dump the whole of
AsyncStorage looking for it.

`EXPO_PUBLIC_*` values ship inside the bundle and are treated as public. Only
two exist: the API origin and a timeout. Neither is a secret, and `.env.example`
carries a warning block saying so.

### Persisted query cache

Allow-listed roots only: `catalog`, `inventory`, `sales`, `purchasing`.

Never persisted: auth, reports, barcode lookups, search results, movement feeds,
**stock availability**, and **mutations of any kind** — nothing on disk can
cause a request to be replayed later.

Company isolation is enforced twice: the storage key contains the company id, so
company B physically reads a different record; and every entry is re-checked on
restore and dropped unless its query key names the company being restored.

**Per-root maximum age** (Phase 11 — one 24-hour ceiling for everything was
wrong):

| root | age | reasoning |
| --- | --- | --- |
| `catalog` | 24 h | a product name or price a day old is an out-of-date catalog, which is what a catalog cache is for |
| `inventory` | **1 h** | these rows carry a quantity; a day-old one looks current and is wrong by a day of trading |
| `sales`, `purchasing` | 6 h | one shift — a document whose status moves during a day |

Everything restored is marked stale and refetched as soon as there is a network,
and the UI says how old it is. Sign-out clears **every** persisted cache, not
only the active company's.

### Release configuration

A release build now **refuses to start** when `EXPO_PUBLIC_API_URL` is unset —
it previously fell back to a localhost development URL, which would have shipped
an app pointing at the phone's own loopback. It also refuses plain `http://` to
a remote host, because that is bearer tokens over the air unencrypted.

### Crash screens

Error boundaries show a heading, a sentence and a "Try again" button. The stack
and the component tree go to the log, never to the screen; the raw error message
is rendered only when `__DEV__`.

### Screenshot / app-switcher masking — NOT implemented

Considered and deliberately declined. Masking inventory and sales screens in the
app switcher would need a platform-specific overlay, would flicker on every
foreground transition, and protects against an attacker who already has the
unlocked device — at which point they can simply open the app. The device lock
screen is the control that matters here. Revisit if a customer's policy requires
it.

---

## 11. Known limitations

Each of these is a real gap, stated rather than papered over.

1. **Company login reveals whether a company code exists.** It answers
   `AUTH_COMPANY_NOT_FOUND` / `AUTH_COMPANY_INACTIVE` before checking
   credentials, because a company code is printed on the shop's own paperwork
   and a clear "wrong code" is worth more to real users. Usernames are not
   revealed: unknown username and wrong password share one answer and one
   bcrypt cost. There is no registration endpoint any more.
2. **The rate limiter is single-instance.** See §7.
3. **`trust proxy` is not configured**, so behind a reverse proxy every caller
   currently counts as the proxy and the limit becomes global rather than per
   client. That is the safe direction (it over-limits), and it must be set at
   deployment time where the number of proxy hops is actually known. Reading
   `X-Forwarded-For` without that configuration would let any caller forge their
   own identity and bypass the limiter entirely.
4. **An access token cannot be revoked before it expires.** Revocation applies
   to refresh tokens; an access token is valid for its 15 minutes. Bounded by
   keeping that lifetime short.
5. **No MFA, no self-service password reset, no email verification.** None
   exists yet. A forgotten password needs an administrator: a company ADMIN
   resets a member's, and a SUPER_ADMIN resets the ones no company ADMIN can —
   the company's only ADMIN, or an account shared with another company.
6. **No audit log of reads.** Inventory movements record who moved what, when,
   from what to what — writes are fully attributable. Nothing records who
   *looked* at a customer list.
7. **Three transitive advisories remain** (§12).
8. **`report:read` is held by every role**, so it grants nothing on its own —
   every reporting endpoint additionally requires its domain permission. Kept
   because permission values are a wire contract and are never renamed.
9. **No device verification.** No Android device or emulator is available on the
   development machine, so the mobile behaviour described above is proved by
   tests and not by hardware.

---

## 12. Dependencies

`pnpm audit`, Phase 11: **3 vulnerabilities — 2 high, 1 moderate. None fixed,
and none reachable at runtime.**

| package | severity | path | assessment |
| --- | --- | --- | --- |
| `image-size` | high ×2 | `metro` → Expo bundler | Denial of service via crafted ICNS / JXL / HEIF. **Build-time only** — Metro is the development bundler and is not in the shipped app or the API. |
| `uuid` | moderate | `@expo/config-plugins` → `xcode` | Missing buffer bounds check in v3/v5/v6. **Build-time only**, in iOS project generation. |

All three are pinned by Expo SDK 57. Patching requires a major bump of a
transitive dependency inside Expo's own toolchain, which the phase brief
explicitly rules out and which would risk the bundler for no runtime benefit.
The correct fix is an Expo SDK upgrade, as separate work.

**The API's own dependency tree is clean.** No advisory affects NestJS,
Mongoose, passport, bcryptjs or anything else the server runs.

---

## 13. Threat model

| threat | control | test | remaining limitation |
| --- | --- | --- | --- |
| **Unauthenticated user** reads business data | `JwtAuthGuard` on every non-public route; `@Public()` is explicit and used on 5 routes | "refuses every business endpoint without a token" | — |
| **Forged or altered token** | HS256 with a ≥32-char secret; user reloaded from the DB per request | "refuses a forged token" | secret rotation signs everyone out |
| **Refresh token replayed as an access token** | separate signing keys; boot fails if equal | "refuses a REFRESH token presented as an access token" | — |
| **Stolen refresh token** | hashed at rest, rotated on use, family burned on replay | "rotates, and burns the whole lineage when a spent token is replayed" | window until the theft is used |
| **Credential stuffing** | uniform error, timing-equalised via dummy hash, 10 failures / 5 min per address | "throttles repeated failed logins…", "…refunds a successful login" | single-instance limiter |
| **Account enumeration** | login is uniform; registration is not, and is rate-limited | "says nothing about the account in a throttled response" | registration oracle — accepted, §11 |
| **Authenticated user reads another tenant's data (BOLA/IDOR)** | company on every query; verified context; identical refusals | 6 cross-tenant cases | — |
| **Client claims another company in the header** | membership verified per request | "refuses a company header naming a company the caller is not in" | — |
| **Privilege escalation via payload** | `forbidNonWhitelisted`; role never read from a DTO | "ignores a globalRole supplied at registration" | — |
| **Privilege escalation via role** | permissions resolved per request from the DB | "refuses a STAFF member the operations reserved for a MANAGER" | — |
| **Revoked membership keeps working** | permissions recomputed per request, never in the token | "cuts access off the moment a membership is deactivated" | access token remains *authenticated* for ≤15 min |
| **MongoDB operator injection** | field-by-field filters; `$`/dotted keys refused | 4 injection cases | — |
| **Regex denial of service** | escaping + length caps | "survives every regex metacharacter as a search term" | — |
| **Resource exhaustion via pagination** | validator-capped `limit` | 12 pagination cases | — |
| **Resource exhaustion via body size** | 256 KB body, 4 KB URL, array caps, payload depth/node ceilings | 3 request-size cases | — |
| **Malformed request crashes the process** | global filter; iterative payload walk | "refuses malformed JSON cleanly, with a request id" | — |
| **Log forgery via request id** | strict `^[A-Za-z0-9_-]{8,64}$`, else generated | "replaces an id that could forge a log entry" | — |
| **Information disclosure through errors** | one conversion point, generic 5xx, no stack/driver/path | "leaks no stack trace, driver message, path or connection string" | — |
| **Stolen device** | tokens in the keychain; no tokens in AsyncStorage or the cache; sign-out clears everything | 5 mobile storage cases | app-switcher content is not masked (§10) |
| **Compromised session, offline** | offline restore is marked *unverified* and revalidated the moment the API is reachable | "does not treat being offline as a reason to expose or drop credentials" | unverified window lasts as long as the outage |
| **Stock corrupted by a concurrent write** | MongoDB transactions; conditional updates; quantity never negative | inventory concurrency suite (Phase 5) | requires a replica set — refused, loudly, on a standalone |
| **Duplicate stock movement from a retry** | idempotency key per user intent, held across attempts | idempotency suite (Phases 5–7, 10) | — |
| **Accidental destruction by a script or test** | test-DB name guard; production guard on seed/admin scripts | 12 guard cases | `sync:indexes` and `migrate` announce rather than refuse — they are legitimate production operations |

---

## 14. Production readiness checklist

Not a deployment. What a deployment would need.

### Required environment

| variable | required | note |
| --- | --- | --- |
| `NODE_ENV` | yes | `production` |
| `MONGODB_URI` | **yes, no default** | must be a **replica set or sharded cluster** — stock mutations use transactions and are refused without them |
| `MONGODB_DB_NAME` | optional | overrides the URI's path |
| `JWT_ACCESS_SECRET` | **yes** | ≥32 chars, generated, distinct |
| `JWT_REFRESH_SECRET` | **yes** | ≥32 chars, generated, **must differ** from the access secret |
| `JWT_ACCESS_TTL` | no (15m) | keep in minutes |
| `JWT_REFRESH_TTL` | no (30d) | |
| `BCRYPT_ROUNDS` | no (12) | 10–15 |
| `CORS_ORIGINS` | **yes in production** | boot fails on `*` |
| `RATE_LIMIT_ENABLED` | no (true) | boot fails on `false` in production |
| `API_PREFIX` | no (`api/v1`) | |
| `LOG_LEVEL` | no (`log`) | `warn` or `log` suggested |
| `PORT` | no (3000) | |

Boot fails, naming the variable and never printing its value, on: a missing or
malformed `MONGODB_URI`; a missing or short JWT secret; equal JWT secrets;
`CORS_ORIGINS=*` in production; `RATE_LIMIT_ENABLED=false` in production; a
bcrypt cost outside 10–15.

### Before serving traffic

- [ ] Replica set or sharded cluster reachable — transactions are **required**
- [ ] `pnpm --filter @stocker/api sync:indexes` — do not rely on `autoIndex`
- [ ] `pnpm --filter @stocker/api build`; start with `node dist/main`
- [ ] Secrets from the process environment or a secret manager, never a file
- [ ] `CORS_ORIGINS` set to the real browser origins
- [ ] **Configure `trust proxy`** if behind a reverse proxy — see §11.3
- [ ] TLS terminated in front of the API; HSTS is sent automatically in production
- [ ] `GET /health` wired to the orchestrator — it is cheap, unauthenticated, and
      reports connection state without naming the host or the credentials
- [ ] Log destination that retains `[requestId] METHOD route status duration`
- [ ] Mobile built with `EXPO_PUBLIC_API_URL` set to an **https** origin

### Liveness vs readiness

Not split, and that is a decision. `GET /health` already reports the database
connection state, which is the only dependency that distinguishes the two here.
A process that cannot reach MongoDB is neither live nor ready in any way an
orchestrator would act on differently. Split it when there is a second
dependency worth distinguishing.

### Not done, on purpose

No deployment, no container image, no CI pipeline, no Play Store release, no
retention policy — historical sales, purchases and stock movements are kept
indefinitely, because they are the business's records rather than the
application's cache.
