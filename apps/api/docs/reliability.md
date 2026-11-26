# Reliability, offline behaviour and performance

Phase 10. What the app does when the network is slow, absent, or lying.

> **Stock-changing operations require server connectivity and are never queued
> offline.** Stock In, Stock Out, Transfer, Adjustment, Purchase Receiving, Sale
> Fulfilment and Sale Return are server-authoritative. If the device cannot
> reach the API, the operation does not happen and the user is told so before
> they tap. Nothing in this application writes a pending mutation to disk.

---

## 1. Connectivity

### Three states, not two

```
online          the API answered recently and the device has a usable link
offline         nothing will get through: no link, or a link with no internet
reconnecting    the device is fine; the API specifically is not answering
```

`isOnline: boolean` cannot express the two states people actually complain
about. A phone on a café Wi-Fi with a captive portal reports a perfectly good
link and reaches nothing; a phone in a stockroom has a link, has internet, and
still cannot reach an API that is being redeployed. The remedies differ — "check
your router" versus "wait, or tell somebody" — so the states differ.

The `fault` field says which:

| fault | meaning | state |
| --- | --- | --- |
| `no-network` | the OS reports no active connection | `offline` |
| `no-internet` | there is a link; the OS says the internet is not reachable over it | `offline` |
| `api-unreachable` | link and internet look fine; our API is not answering | `reconnecting` |

### Two sources of truth

`lib/network/monitor.ts` is the single authority, and it believes two different
things from two different places:

1. **`expo-network`** — what the OS believes about the link. Cheap, immediate,
   and wrong exactly when it matters.
2. **Real requests** — what actually happened when the app tried. Free, because
   the app was making the request anyway, and definitive. The Axios response
   interceptor reports contact on every answer (including a 500 — the packet
   made it there and back) and a failure only when nothing came back at all.

A cancellation reports neither: the app caused it, so it is evidence about
nothing.

### The recovery probe

When the API stops answering while the device still has a link, the monitor
polls `GET /health` on a backoff of 2s, 4s, 8s, 16s, then every 30s, and stops
the moment it answers. `/health` is the right probe because it is public,
unversioned and does no database work.

It runs **only** while the app is foregrounded and only while the device
believes it has a connection. Probing in the background burns battery to learn
something nobody is looking at.

### One listener

`lib/app-state.ts` holds the app's only `AppState` subscription and fans out to
subscribers — the camera, React Query's focus manager and the network monitor.
It opens on the first subscriber and closes on the last, so the number of native
listeners is a property of the app rather than of how many screens happen to be
mounted. `startNetworkMonitor()` is reference-counted for the same reason.

---

## 2. Offline UX

### The banner

A single warning-toned strip at the very top, mounted once in the root layout.
It claims the status-bar inset for itself and hands its children an inset of
zero, so the only movement when it appears is its own height — no double
spacing, and nothing is covered. Overlaying was the alternative and it is worse:
the top of the screen is where the back button lives.

It says one of three things, and none of them is shaped like an error:

```
Offline · Showing saved information
No internet · Showing saved information
Can't reach Stocker · Trying again
```

### Reads stay visible

Cached data is shown while offline, with a line above it saying so:

```
Offline · Last updated 10:42
```

A wall-clock time, not "5 minutes ago" — a relative label has to keep
re-rendering to stay true, and a stale one is worse than useless.

### "No products" is never shown for a failed request

Zero results and "we could not ask" are different facts. Confusing them is how
somebody concludes the catalog is empty and starts creating duplicates of
everything in it. When the app is offline with nothing cached, screens render
`OfflineEmptyState` instead of their empty state.

### Pull-to-refresh

`useRefreshHandle` is the one implementation. A second pull while the first is
running does nothing; a pull while offline sends no request and instead re-asks
the OS and the server whether we are back — which is the only useful work
available — and answers with a sentence rather than an error box. The spinner
always stops.

---

## 3. Mutation safety

### Never a false success

"Recorded", "Fulfilled" and "Received" are only ever rendered from a mutation's
`onSuccess`, i.e. after the server confirmed it.

### Never a false failure

`mutationCertainty(error)` answers "did that actually happen?" with two values:

```
unapplied   the server refused, or the request never left the device
unknown     the request may have been received, executed and committed,
            and only the RESPONSE was lost
```

The rules, in order:

1. A cancellation is the app's own doing — and nothing here cancels a mutation.
2. Any error code the **server chose to send** is a refusal it decided.
   `INSUFFICIENT_STOCK`, `SALE_INVALID_STATUS`, `IDEMPOTENCY_KEY_REUSED`,
   `TRANSACTION_UNAVAILABLE` and the rest are all decided before any write, or
   inside a transaction that rolled back as a whole.
3. The five exceptions — `NETWORK_ERROR`, `TIMEOUT`, `INTERNAL_SERVER_ERROR`,
   `SERVICE_UNAVAILABLE`, `UNKNOWN` — are where the server either never spoke or
   did not finish its sentence. For those: a 4xx is still a refusal, a 5xx is
   unknown, and no status at all is unknown **unless** the app already knew the
   device was offline when the request was dispatched, in which case it never
   left and nothing can have happened.

That last clause is why the Axios request interceptor records
`__stockerDispatchedOffline` **before** the attempt. Afterwards the answer has
changed: the failure itself flips the monitor.

An unknown result renders:

```
Couldn't confirm the stock out

Your connection was interrupted before the server answered.
Trying again is safe — this operation will not be recorded twice.
```

### Idempotency

One key per **user intent**, held in a ref across every attempt and renewed only
after a committed operation. A key minted inside the mutation function would be
new on each attempt, which is precisely the bug idempotency exists to prevent.
Retrying an unknown result is therefore safe, and the UI says so.

`IDEMPOTENCY_KEY_REUSED` means the key was already used for a *different*
operation: the earlier one stands, this one did nothing, and the message says
that rather than "duplicate operation".

### Double submission

Two taps inside one React batch both observe `isPending === false`, so a
disabled button cannot stop the second on its own. `useSingleSubmit` flips a ref
synchronously inside the handler, before React is asked anything. Released in
`onSettled`, so a failure is one tap away from a retry.

### Blocked offline

`useMutationGate` disables the submit button on the three stock-changing forms
while the app is not online, and says why. Combined with React Query's
`networkMode: 'always'` for mutations — which makes an offline mutation fail
immediately rather than pausing and replaying later — there is no path by which
a stock movement is silently queued.

---

## 4. Retry rules

Defined once, in `lib/query/query-client.ts`.

| condition | retried? |
| --- | --- |
| `TIMEOUT` | yes |
| `NETWORK_ERROR` | yes |
| 5xx | yes |
| 4xx (including 400/401/403/404/409/422) | no |
| 429 | no — backing off is the remedy, not hammering |
| business-rule codes (all arrive as 4xx) | no |
| `CANCELLED` | no — retrying resurrects the superseded request |
| anything that is not an `ApiError` | no |

Two attempts maximum, backing off 1s then 2s. **Mutations are never retried
automatically**, even though every stock operation carries an idempotency key
that would make one safe: a silent retry behind a spinner leaves the person
holding the phone unable to tell a slow network from a refused operation.

### Network modes

```
queries     offlineFirst   cached data first, ONE honest attempt even when the
                           app believes it is offline (the OS is regularly
                           wrong), then wait for connectivity rather than
                           burning the backoff against a dead radio
mutations   always         never pause-and-replay. See above.
```

`onlineManager` reports online **only** for the monitor's `online` state, so
recovery works in both directions — rejoining a network and a server that starts
answering again both flip it. `refetchOnReconnect: true` (not `'always'`) means
only mounted, stale queries refetch: one request per visible screen, not one per
cache entry the user has ever touched. That is the whole of the anti-storm
strategy.

---

## 5. Timeouts

```
default   EXPO_PUBLIC_API_TIMEOUT, 15s unless overridden
boot      min(default, 8s)    the startup /auth/me — it holds the splash screen
report    max(default, 30s)   server-side aggregations over a date range
probe     5s                  GET /health liveness check
```

Chosen against a 3G-in-a-warehouse baseline, not an office Wi-Fi one. Nothing is
minutes long: a request that cannot answer within half a minute is one the user
should be told about, not one to wait out. What a user actually waits is the
timeout multiplied by the retry count, so the timeout — not the backoff — is the
number to change if a failure feels slow.

---

## 6. Cancellation

Every read transport takes `RequestOptions { signal, timeoutMs }` and every
`queryFn` passes React Query's signal through. Mutations deliberately do not:
aborting a POST tells you nothing about whether the server already did the work.

The search race is handled structurally rather than by a guard. `"nik"` and
`"nike"` are different query keys, so a late `"nik"` answer is written to an
entry nothing is observing — it cannot overwrite `"nike"` on screen. The signal
is what stops it also costing bandwidth. The 300 ms debounce means a
seven-letter search is one request rather than seven.

The barcode scanner holds its own `AbortController`: a closed sheet, a blurred
screen, an unmounted route or a new scan aborts the previous lookup, and an
aborted lookup resolves to `{ kind: 'cancelled' }` — no buzz, no notice, no
state change.

---

## 7. Authentication resilience

### Refresh deduplication

One `/auth/refresh` for any number of simultaneous 401s. Single-flighted twice —
in `apiClient` and again in the session bridge — because the losers of that race
would present an already-rotated refresh token and be signed out.

A replayed request is marked, so a second 401 on the replay cannot start a
refresh loop. `/auth/login`, `/auth/platform/login`, `/auth/refresh` and
`/auth/logout` never trigger a refresh at all.

### A network failure is not a session failure

This is the rule the whole section exists for.

| what happened | what the app does |
| --- | --- |
| server says the refresh token is dead | end the session, sign out |
| refresh request gets no answer | keep the credentials, stay signed in |
| device is offline | do not attempt a refresh at all |
| startup `/auth/me` refused | end the session |
| startup `/auth/me` gets no answer | restore from the local snapshot, unverified |

### Starting offline

`lib/auth/session-snapshot.ts` keeps the last confirmed `/auth/me` payload in
AsyncStorage — user, memberships, permissions. **Never tokens**, which stay in
SecureStore. It is not authority: nothing there grants anything, the permission
list decides which buttons to *draw*, and the server recomputes and enforces the
real set on every request.

A cold start with no connection restores from it and marks the session
`verified: false`. `useSessionRevalidation` calls `/auth/me` the moment the API
is reachable; a session the server no longer recognises ends there. The snapshot
expires after seven days and is re-parsed on every read.

### Sign-out

`endSession()` clears the tokens, both stores, the session snapshot and **every**
persisted query cache — not just the active company's, because the next person
to use the device may be a different user with a different membership list.
`useLogout` additionally cancels every in-flight query before the credentials go,
so a dashboard request started a moment earlier cannot resolve into a cache the
next user is about to read.

---

## 8. Query cache

### What is persisted

Roots on the allow-list, and nothing else: `catalog`, `inventory`, `sales`,
`purchasing`. A new feature has to opt in, having thought about it.

Excluded under those roots, each for its own reason:

| excluded | why |
| --- | --- |
| `inventory/positions` | what an operation form calls "available". A figure restored from disk is how somebody confidently ships stock that is not there. |
| `inventory/movements` | an append-only feed with no natural end |
| any key with a non-empty `search` | "nike", "nike a", "nike air" are three entries produced in two seconds and never wanted again |
| `reports` | large aggregation payloads with a 60s stale time already |
| `scanner` | a snapshot of one item taken while somebody stood in front of it |
| `auth`, `companies`, `health` | session state, not screen data |

**No mutations, ever.** `shouldDehydrateMutation` returns `false` and
`mutations: []` is written explicitly. Nothing in the persistence layer can
cause a request to be replayed later.

### Bounds

```
version    2       a mismatch DISCARDS rather than migrates
max age    24h     bounds what is displayed before a refetch
max size   512KB   oldest entries dropped until it fits
throttle   3s      at most one write per three seconds, plus a flush on stop
```

Corruption, a version bump and an expired record all delete the file and start
cold. The cache is a copy of something the server still has: re-fetching costs
one request, while a migration bug renders wrong data confidently.

### Company isolation

Enforced **twice**, because a leak here is a data-protection incident rather
than an inconvenience:

1. the storage key contains the company id — `stocker.query-cache.v2.<companyId>`
   — so company B physically reads a different record than company A wrote;
2. every entry is re-checked on restore and dropped unless its query key names
   the company being restored.

In memory, every company-scoped key carries the company id at index 1, so a
switch reads a different cache entry rather than briefly rendering the previous
tenant under the new name. `useSelectCompany` also clears the whole cache before
switching.

### Invalidation families

Unchanged from earlier phases, and deliberately narrow:

| after | invalidates |
| --- | --- |
| stock operation | inventory lists, that variant's positions, the affected details, the movement feed, and the stock/movement/activity reports |
| receiving | the order, its receipts, the order lists, plus the stock families above and the purchase reports |
| sale fulfilment / return | the sale, the sale lists, plus the stock families above and the sales reports |
| catalog create/update | the product lists; details are written straight from the response |
| customer / supplier mutation | that subtree only — never the orders |

Nothing invalidates a whole root.

---

## 9. Error handling

### Boundaries

```
App
 └── ErrorBoundary "the app"        nothing can produce a white screen
      └── OfflineBannerHost
           └── (app) group
                └── ErrorBoundary "this screen"   resets on navigation
                     └── Stack
```

Two, not one, and not one per card. The group boundary is where the day-to-day
work happens: a crash in a report, a product card or a list row is caught with
the session, the navigation state and the cache all intact, and the user gets a
"Try again" instead of being thrown back to a sign-in screen over a null
dereference in a badge. It resets on `pathname`, so navigating away is enough.

The stack goes to the log, never to the screen — it tells the user nothing they
can act on and tells anybody looking over their shoulder rather more than they
should see. In development the message alone is rendered underneath.

### Error mapping

Every `ApiErrorCode` maps to a sentence in `lib/api/errors.ts`, and three
domains refine it further where the server sends usable figures —
`getStockErrorMessage` turns `INSUFFICIENT_STOCK` into "Only 4 units available
at Shop. You asked for 30." No status code, stack trace or driver message ever
reaches a screen.

### Form recovery

A failed mutation leaves every entered value in place and re-enables the button.
Quantities, notes, locations and line items all survive; the idempotency key
survives too, which is what makes the retry safe.

---

## 10. Logging

### Mobile

`lib/logger.ts` is the one seam. Development prints everything from `debug` up;
a release build starts at `warn`. Every structured payload passes through
`redact`, which replaces the value of any property whose name contains `token`,
`password`, `secret`, `authorization`, `credential`, `passphrase`, `apikey`,
`cookie`, `session`, `mongodb`, `uri`, `idempotencykey` or `fingerprint`.

An `Error` is printed as `Name: message` and its `cause` is **dropped** — for an
`ApiError` that cause is the originating Axios request, refresh token and all.

The only line logged per failed request is its shape: code, status, method and
request id. No URL with a document id in it, no body, no headers.

### API

Two lines per request at most:

```
Request   [<id>] GET /api/v1/products 200 34ms
          slower than 2s is logged at warn instead of debug
Error     [<id>] GET /api/v1/products/:id -> 404 PRODUCT_NOT_FOUND
```

The **route pattern**, not the URL: `/api/v1/products/:id` groups, and a
document id is customer data with no reason to be in a log file. `/health` is
not logged unless it fails.

Never logged: the Authorization header, request bodies, response bodies, query
strings, the company id.

### Request ids

`X-Request-Id`, generated by the mobile client per attempt and echoed by the
server on every response. A client-supplied value is accepted only if it matches
`^[A-Za-z0-9_-]{8,64}$` — the value is printed verbatim, so a newline would let
a caller forge a log entry and an escape sequence could rewrite the terminal of
whoever reads the file. Anything else is replaced with 16 random hex characters.

The id is assigned in **middleware**, not an interceptor, so a request rejected
by body-parser (oversized payload, malformed JSON) still has one — those are
exactly the failures that need correlating. It also appears on every error
envelope as `requestId`, so a user can quote it.

Not distributed tracing. No spans, no propagation context, no collector.

---

## 11. Backend query safety

Unchanged rules from earlier phases, re-audited:

- every filter is assembled field by field from validated DTO properties;
  no request object is ever handed to Mongoose
- every user-supplied string that reaches a regex goes through `escapeRegex`
- every sort field resolves through an allow-list
- every list endpoint extends `PageQueryDto`, whose `limit` is **capped by the
  validator** at 100 — `?limit=1000000` is a 400, not an expensive query
- every company-scoped query carries the company filter

Phase 10 added one bound that was missing: `buildSearchClauses` in the products
service resolved brand, category and variant ids without a limit, and those ids
travel into an `$in` on the product query. A one-letter search across a large
catalog would have built an `$in` with thousands of entries. Capped at 200 —
more than any page of results needs, and a ceiling on the worst case rather than
a hope that it will not happen.

---

## 12. Performance baseline

Measured on this machine, 2026-08-26, against a throwaway `stocker_perf`
database seeded with the project's own scripts plus 400 generated products.
**The database is a remote MongoDB Atlas cluster reached over the internet**, so
the medians include one WAN round trip and the p95 tail is dominated by network
variance rather than by server work. Read the medians; treat the tail as an
upper bound on this connection, not as a property of the code.

Dataset: 405 products, 815 variants, 824 inventory rows, 31 movements, 6 sales,
5 purchase orders, 3 customers.

| operation | median | p95 | response |
| --- | --- | --- | --- |
| `GET /health` | 0.6 ms | 1.1 ms | 246 B |
| `GET /auth/me` | 15.4 ms | 239 ms | 1.6 KB |
| product list (20) | 23.2 ms | 676 ms | 7.8 KB |
| product search | 30.2 ms | 534 ms | 7.8 KB |
| inventory list (20) | 25.3 ms | 637 ms | 6.7 KB |
| inventory detail | 22.8 ms | 485 ms | 1.1 KB |
| sales list (20) | 17.4 ms | 713 ms | 2.1 KB |
| purchase list (20) | 17.9 ms | 683 ms | 2.2 KB |
| customer list (20) | 14.2 ms | 245 ms | 878 B |
| dashboard | 40.6 ms | 731 ms | 1.6 KB |
| sales report summary | 14.9 ms | 20 ms | 487 B |
| sales report trend | 13.8 ms | 46 ms | 3.0 KB |
| activity feed (25) | 30.0 ms | 782 ms | 8.2 KB |
| barcode lookup | 16.1 ms | 688 ms | 472 B |

30 samples each (20 for the reports), one discarded warm-up. No response for a
default page exceeds 8.3 KB.

### Mobile

Startup is instrumented in `lib/boot-timing.ts`, which records four marks and
prints the intervals once in development:

```
moduleLoad -> bootstrapStart    bundle parsed, root layout mounted
bootstrapStart -> sessionReady  the only part the app controls
sessionReady -> firstScreen     navigator rendered
```

**No device figures are reported. There is no Android device or emulator
available on this machine** (`adb devices` empty, no AVDs), so cold-start,
scroll and scanner-startup timings have not been measured and are not claimed.

Bundle sizes, which are measurable here:

```
Android JS bundle   5.8 MB Hermes bytecode (.hbc)
Web export          per-route chunks of ~18 KB over a shared runtime
```

The splash screen waits for a keychain read, a snapshot read and — only when
there is a network — one `/auth/me` on an eight-second budget. It does not wait
for products, inventory, the dashboard or any other screen's data.

---

## 13. Known limitations

1. **No offline mutations, by design.** Stock never changes without the server.
   A future phase wanting queued operations needs a real offline transaction
   architecture — conflict resolution, replay ordering, and a way to tell a user
   that something they did an hour ago has just been refused.
2. **No real-device verification.** Everything above the native boundary is
   tested; the banner, the offline transition, the scanner lifecycle and the
   background/foreground behaviour have not been watched on hardware.
3. **`isInternetReachable` is Android-only in practice.** On iOS it mirrors
   `isConnected`, so the `no-internet` state will effectively never appear
   there; the `api-unreachable` state covers the same ground more slowly, via
   the first failed request.
4. **The persisted cache is per company, not per user.** Two users of the same
   company on one device would share it between sign-outs — except that
   `endSession` clears every record, so in practice they cannot.
5. **The performance baseline is WAN-bound.** Against a local MongoDB the
   medians would be several milliseconds lower and the tail far tighter.
6. **The recovery probe is unauthenticated.** It proves the API is reachable,
   not that the session is valid; a server that is up but has revoked the token
   still shows `online` until the next real request fails.
