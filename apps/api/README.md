# @stocker/api

The Stocker inventory management API — [NestJS 11](https://nestjs.com) on Node, with MongoDB
via Mongoose.

> **Phase 1 — foundation only.** What exists today is the application skeleton: configuration
> and environment validation, the database connection, the global response/error envelope, and
> a single health probe. There are no business modules, no schemas and no authentication yet.
> See [Not in this phase](#not-in-this-phase).

---

## Prerequisites

| Requirement | Notes                                                                         |
| ----------- | ----------------------------------------------------------------------------- |
| Node        | **20.19+** (the repo is developed on Node 24)                                 |
| pnpm        | **10+** — this is a pnpm workspace; install from the repo root, not from here |
| MongoDB     | Any reachable instance (see below)                                            |

Any MongoDB the API can reach will do:

- **Docker** — `docker compose up -d` from the repo root starts one on `127.0.0.1:27017`.
- **Local install** — MongoDB Community Server.
- **Atlas** — a free M0 cluster; use the `mongodb+srv://` connection string.

## Setup

Run all commands from the **repo root** so pnpm resolves the workspace:

```bash
pnpm install
cp apps/api/.env.example apps/api/.env
```

Then open `apps/api/.env` and set `MONGODB_URI`. It is the only variable without a default, and
the process refuses to start without it. Every variable is documented in
[`.env.example`](./.env.example).

`.env.local` is loaded after `.env` and overrides it — use it for personal overrides. Both are
gitignored; only `.env.example` is committed.

Configuration is validated at boot, so a missing or malformed variable aborts startup with a
message naming it. Values are never printed (a connection string can contain a password).

## Running

```bash
pnpm --filter @stocker/api start:dev    # watch mode, development database (stocker_dev)
pnpm --filter @stocker/api start:main   # the real data (stocker), NODE_ENV=production
pnpm --filter @stocker/api build        # compile to dist/
pnpm --filter @stocker/api start:prod   # run the compiled build
pnpm --filter @stocker/api lint         # eslint
pnpm --filter @stocker/api typecheck    # tsc --noEmit
pnpm --filter @stocker/api test         # jest unit tests
```

The root package.json provides shortcuts: `pnpm dev:api`, `pnpm start:api` (= `start:main`), and
`pnpm api <script>` for any of the above. `pnpm -r build | typecheck | lint` run across every
workspace package.

**Two databases, one cluster.** `.env` points at `stocker_dev`, so development, the seed scripts
and every other script work there by default. `start:main` loads `.env.production` on top of
`.env` (its values win): `MONGODB_DB_NAME=stocker`, `NODE_ENV=production` and an explicit
`CORS_ORIGINS`. Under production the seed and admin scripts refuse to write without an explicit
override, and Mongoose does not build indexes, so run `sync:indexes` against `stocker` after a
schema adds one.

The server binds to `0.0.0.0`, not `localhost`, so an Android emulator or a physical device on
the same network can reach it.

Verify it is up:

```bash
curl http://localhost:3000/health
```

## Project layout

```
src/
├── config/      Typed configuration factory + env validation (fail-fast at boot)
├── database/    MongooseModule.forRootAsync, reading MONGODB_URI from config
├── common/      Cross-cutting: response envelope, exception filter, interceptors,
│                error codes, shared DTOs. Nothing domain-specific belongs here.
├── modules/     Feature modules — one folder per bounded context.
│   └── health/  The only module in Phase 1.
├── app.module.ts  Wires config, database and feature modules; registers the
│                  global pipe, interceptor and filter as DI providers.
└── main.ts        Bootstrap: log levels, global prefix, CORS, shutdown hooks.
```

The global pipe/interceptor/filter are registered through `APP_PIPE` / `APP_INTERCEPTOR` /
`APP_FILTER` providers rather than `app.useGlobal*()`, so they can inject services and be
overridden in tests.

Imports may use the `@/*` alias for `src/*` (`import { ErrorCode } from '@/common'`) instead of
long relative paths.

## Endpoints

Everything is mounted under `API_PREFIX` (default `api/v1`) — **except** the health probe, which
is deliberately excluded and stays at the root so infrastructure probes need no version-aware
configuration.

### `GET /health`

Liveness and dependency check. Returns `200` with `status: "ok"`, or `status: "degraded"` when
the API is up but MongoDB is not reachable.

```json
{
  "success": true,
  "data": {
    "status": "ok",
    "message": "Inventory API is running",
    "uptime": 128,
    "environment": "development",
    "version": "0.1.0",
    "database": { "status": "connected", "name": "stocker" }
  },
  "timestamp": "2026-08-22T10:00:00.000Z",
  "path": "/health"
}
```

No other endpoints exist yet.

## Response envelope

Every response — success or failure — is wrapped in the same envelope. Clients can branch on
`success` alone.

**Success.** A global interceptor wraps whatever a controller returns; handlers return plain
payloads and never build the envelope themselves.

```json
{
  "success": true,
  "data": { "id": "...", "name": "..." },
  "timestamp": "2026-08-22T10:00:00.000Z",
  "path": "/api/v1/products"
}
```

**Failure.** A global exception filter catches everything. Framework stack traces are never sent
to a client.

```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Validation failed",
    "details": [{ "field": "page", "constraints": ["must be an integer"] }]
  },
  "timestamp": "2026-08-22T10:00:00.000Z",
  "path": "/api/v1/products"
}
```

- `error.details` is optional and populated only for validation failures.
- **5xx responses log the real cause server-side but return a generic message**, so an internal
  error can never leak a stack trace, a query or a connection string.

### Error codes

`error.code` is a stable machine-readable identifier — part of the public wire contract. Clients
should branch on it rather than on HTTP status or message text. Codes are only ever added, never
renamed.

| Code                    | HTTP        | Meaning                                        |
| ----------------------- | ----------- | ---------------------------------------------- |
| `VALIDATION_ERROR`      | 400         | Request body/query failed validation           |
| `BAD_REQUEST`           | 400         | Malformed request, not a field-level failure   |
| `UNAUTHORIZED`          | 401         | Missing or invalid credentials                 |
| `FORBIDDEN`             | 403         | Authenticated but not permitted                |
| `NOT_FOUND`             | 404         | Resource does not exist                        |
| `CONFLICT`              | 409         | Violates a uniqueness or state constraint      |
| `UNPROCESSABLE_ENTITY`  | 422         | Well-formed but semantically rejected          |
| `RATE_LIMITED`          | 429         | Too many requests                              |
| `INTERNAL_SERVER_ERROR` | 500         | Unexpected server fault (details stay in logs) |
| `SERVICE_UNAVAILABLE`   | 502/503/504 | A dependency is down or timed out              |

Unmapped 5xx statuses collapse to `INTERNAL_SERVER_ERROR`, unmapped 4xx to `BAD_REQUEST`.

## Conventions

- **Strict TypeScript.** No `any`, no `@ts-ignore`. `strictPropertyInitialization` is the one
  exception — off, because class-transformer populates DTO fields at runtime.
- **No hardcoded configuration.** Ports, URIs and secrets come from `ConfigService` only.
- Formatting is Prettier's job (`pnpm format` at the root); ESLint only checks correctness.

## Not in this phase

Documented as the intended shape, but **not implemented**: authentication (JWT, roles, guards)
and the business modules — `auth`, `users`, `companies`, `products`, `categories`, `inventory`,
`suppliers`, `purchases`, `sales`, `reports`, `notifications`. Each will land as a folder under
`src/modules/` following the health module's structure.
