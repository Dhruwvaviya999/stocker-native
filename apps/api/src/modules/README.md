# Feature modules

Everything that models a piece of the inventory domain lives here as a NestJS feature
module. Cross-cutting machinery does not: the response envelope, exception filter,
`ErrorCode` enum and shared DTO primitives live in `src/common/`, configuration in
`src/config/`, and the Mongoose connection in `src/database/`.

> **Phase 1 status — only `health` is implemented.** Every other module listed below is
> planned and documented here so that the first person to build one does not have to
> invent the layout. Do not scaffold empty folders ahead of time.

## Standard layout

Every module follows the same shape. Add a file only when the module actually needs it.

```
modules/<feature>/
  <feature>.module.ts        # wiring only: imports, controllers, providers, exports
  <feature>.controller.ts    # HTTP surface — thin
  <feature>.service.ts       # business logic
  dto/                       # request DTOs (class-validator) + response contracts
  schemas/                   # Mongoose schemas (@Schema/@Prop), registered via
                             #   MongooseModule.forFeature([...]) in the module
  <feature>.repository.ts    # ONLY when data access outgrows the service
```

Naming is `kebab-case.role.ts` (`create-product.dto.ts`, `product.schema.ts`,
`stock-level.service.ts`). One exported class per file; the filename names the class.

`health` is the reference implementation, minus `schemas/` and the repository — it reads
connection state rather than owning a collection.

## Planned modules

| Module          | Owns                                                               |
| --------------- | ------------------------------------------------------------------ |
| `health`        | Liveness/readiness probe. **Implemented (Phase 1).**               |
| `auth`          | Login, token issue/refresh, guards and the current-user decorator. |
| `users`         | Application users, their roles and profile data.                   |
| `companies`     | Tenant/company records that scope every other collection.          |
| `products`      | Product catalogue: SKU, pricing, units, barcodes.                  |
| `categories`    | Product categorisation, including nesting.                         |
| `inventory`     | Stock levels, adjustments and movement history.                    |
| `suppliers`     | Supplier directory and contact details.                            |
| `purchases`     | Purchase orders and goods received against them.                   |
| `sales`         | Sales orders, invoices and returns.                                |
| `reports`       | Read-only aggregations over the collections above.                 |
| `notifications` | Low-stock and expiry alerts, delivery preferences.                 |

Order matters: `auth`, `users` and `companies` establish the identity and tenancy that
the rest of the domain depends on, so build them before the transactional modules.

## Conventions

**Controllers stay thin.** A handler validates its input via DTO types, delegates to a
service, and returns the result. No database calls, no branching on domain state, no
manual envelope building. If a handler is more than a few lines, the logic belongs in the
service.

**Services hold the logic.** They are the only place that decides what a request means:
invariants, orchestration across repositories, permission checks beyond a guard. Services
are injectable and unit-testable without HTTP.

**DTOs validate input.** Request DTOs are classes in `dto/` decorated with
class-validator, transformed and whitelisted by the global `ValidationPipe` configured in
`src/common/pipes/validation.options.ts`. Unknown properties are stripped, so any field a
client may send must be declared. Response shapes are plain typed interfaces with no
decorators — see `health/dto/health-response.dto.ts`.

**Every response flows through the global envelope.** `ResponseInterceptor` wraps whatever
a handler returns as `{ success: true, data, timestamp, path }`. Return the payload
itself; never assemble the envelope by hand, and never write to the `Response` object
directly unless you are streaming (in which case document why).

**Domain errors extend `AppException`.** Throw a subclass of
`src/common/exceptions/app.exception.ts` with a stable `ErrorCode` and an HTTP status,
and the global exception filter formats it as
`{ success: false, error: { code, message, details? }, timestamp, path }`. Prefer a named
exception per failure mode over a bare `HttpException`, so the wire-level `code` is a
deliberate decision rather than something inferred from a status. Unhandled errors are
logged server-side and returned to the client as a generic
`INTERNAL_SERVER_ERROR` — never leak internals in a message.

**Schemas stay module-local.** Define them under `schemas/`, register with
`MongooseModule.forFeature()` in the owning module, and inject models with
`@InjectModel()`. If another module needs the model, export it from the owning module and
import that module — do not re-register the same schema in two places.

**Reach for a repository only when it earns its place.** A service that runs a handful of
model calls is fine as-is. Extract `<feature>.repository.ts` when query building becomes
substantial, is reused across services, or you want the service unit-tested without
Mongoose.

**Modules declare their own dependencies.** `imports` lists exactly what the module uses.
No import is needed for `ConfigService` or the Mongoose connection — `ConfigModule` is
registered globally in `AppModule` and Mongoose's core module is `@Global()`.

## Adding a module

1. Create `modules/<feature>/` with the module, controller and service.
2. Add `schemas/` and register them with `MongooseModule.forFeature()` if the feature owns
   data.
3. Add request DTOs under `dto/` with class-validator decorators, plus a typed response
   contract for the mobile client to mirror.
4. Define the feature's failure modes as `AppException` subclasses with the right
   `ErrorCode`.
5. Register the module in `src/app.module.ts`.
6. Cover the service with unit tests (`*.spec.ts`, colocated) and the routes with an e2e
   test where the contract matters.

Routes are served under the `api/v1` global prefix set in `main.ts`. `GET /health` is the
one documented exception — it is excluded from the prefix and left unauthenticated so
probes can hit a stable root path.
