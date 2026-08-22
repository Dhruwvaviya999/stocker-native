# Stocker

An inventory management platform: an Expo/React Native mobile client and a NestJS + MongoDB API,
in a pnpm workspace.

> **Phase 1 — foundation.** This repository currently contains the technical foundation and the
> design system only. Authentication, companies, products, inventory movements, suppliers,
> purchasing, sales, barcode scanning, reporting, notifications and offline support are
> deliberately **not** implemented yet. See [Scope](#scope) below.

---

## Layout

```
stocker/
├─ apps/
│  ├─ api/        NestJS 11 + Mongoose 9 REST API
│  └─ mobile/     Expo SDK 57 + Expo Router + NativeWind app
├─ docker-compose.yml   optional local MongoDB
├─ pnpm-workspace.yaml
└─ package.json         workspace scripts
```

Each app owns its own README with details:

- [`apps/mobile/README.md`](apps/mobile/README.md) — app structure and design-system rules
- [`apps/api/README.md`](apps/api/README.md) — API structure and the response contract

---

## Prerequisites

| Tool    | Version    | Notes                                          |
| ------- | ---------- | ---------------------------------------------- |
| Node.js | ≥ 20.19    | Mongoose 9 requires it                         |
| pnpm    | ≥ 10       | `corepack enable` or `npm i -g pnpm`           |
| MongoDB | any recent | local install, Docker, or a free Atlas cluster |

---

## Setup

```bash
pnpm install

cp apps/api/.env.example    apps/api/.env
cp apps/mobile/.env.example apps/mobile/.env
```

Then edit `apps/api/.env`. Three values have no usable default:

| Variable             | Notes                                                     |
| -------------------- | --------------------------------------------------------- |
| `MONGODB_URI`        | any reachable MongoDB                                      |
| `JWT_ACCESS_SECRET`  | ≥ 32 chars                                                 |
| `JWT_REFRESH_SECRET` | ≥ 32 chars, and **different** from the access secret       |

Generate each secret with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

The API refuses to boot if a secret is missing, too short, or reused across both — using one
key for both would let a refresh token authenticate as an access token.

**Need a MongoDB?** Any one of these works:

```bash
docker compose up -d          # then MONGODB_URI=mongodb://127.0.0.1:27017/stocker
```

…or point `MONGODB_URI` at a local install, or at a free
[Atlas](https://www.mongodb.com/atlas) cluster.

---

## Running

Two terminals:

```bash
pnpm dev:api        # NestJS on http://localhost:3000
pnpm dev:mobile     # Expo dev server
```

Check the API is up:

```bash
curl http://localhost:3000/health
```

```json
{
  "success": true,
  "data": {
    "status": "ok",
    "message": "Inventory API is running",
    "database": { "status": "connected", "name": "stocker" }
  },
  "timestamp": "…",
  "path": "/health"
}
```

The mobile **Overview** screen calls this same endpoint and renders the result, which is the
end-to-end integration check for this phase.

### Connecting the app to the API

`EXPO_PUBLIC_API_URL` in `apps/mobile/.env` must be reachable **from the device**, which is not
the same as reachable from your laptop:

| Target             | Value                       |
| ------------------ | --------------------------- |
| iOS simulator, web | `http://localhost:3000`     |
| Android emulator   | `http://10.0.2.2:3000`      |
| Physical device    | `http://<your-LAN-IP>:3000` |

The API binds to `0.0.0.0` so emulators and devices on your network can reach it.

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

Target one app directly with `pnpm --filter @stocker/api …` or `--filter @stocker/mobile …`.

---

## Architecture notes

**Monorepo.** pnpm workspace with `nodeLinker: hoisted`. The hoisted linker is required: Metro
cannot resolve pnpm's default symlinked layout, and NativeWind re-exports a JSX runtime from a
transitive dependency.

**API.** Modular NestJS. Configuration is validated at boot (`src/config`), Mongoose is wired in
`src/database`, and `src/common` holds the cross-cutting layer — a global response interceptor
that wraps every success in a `{ success, data, timestamp, path }` envelope, and a global
exception filter that turns every error, including Mongoose's, into the matching
`{ success: false, error: { code, message, details? } }` shape. Feature modules live in
`src/modules`; only `health` exists so far. Everything else routes under `/api/v1`; `/health` is
deliberately excluded from that prefix as a probe convention.

**Mobile.** Expo Router file-based routing. Shared UI is split by role — `components/ui`
(primitives), `components/form`, `components/layout`, `components/feedback`, `components/overlay`
— while `features/` holds vertical slices (`features/health` is the template). `lib/` holds
cross-cutting infrastructure: the Axios client with its auth-token seam, the TanStack Query
client, environment parsing and validation helpers. Server state belongs to TanStack Query;
Zustand holds only client state.

**Design system.** Colours are semantic tokens defined once as CSS variables in
`apps/mobile/global.css` and consumed exclusively through NativeWind classes (`bg-surface`,
`text-muted`). Light and dark are the same token names with different values, so themes swap
without any component knowing. Every contrast pair is checked against WCAG 2.1 AA by
`pnpm --filter @stocker/mobile check:contrast`.

---

## Scope

**In this phase:** monorepo and tooling, the design system and component library, navigation,
theming (light/dark), the API client and error handling, TanStack Query and Zustand setup,
validation architecture on both sides, the response envelope, global error handling, MongoDB
connectivity, and `GET /health` consumed by the app.

**Not in this phase:** login/registration, JWT and refresh tokens, roles and permissions,
companies, products, categories, inventory movements, suppliers, purchase orders, sales,
barcode scanning, reports, notifications, offline support, Redis, deployment.
