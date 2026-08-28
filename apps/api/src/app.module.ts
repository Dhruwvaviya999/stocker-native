import { MiddlewareConsumer, Module, NestModule, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import {
  AllExceptionsFilter,
  PayloadGuardMiddleware,
  RateLimitGuard,
  RateLimitRefundInterceptor,
  RateLimitStore,
  RequestContextMiddleware,
  RequestLoggingInterceptor,
  ResponseInterceptor,
  SecurityHeadersMiddleware,
  validationPipeOptions,
} from './common';
import { configuration, validateEnv } from './config';
import { DatabaseModule } from './database/database.module';
import { AuditModule } from './modules/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { AuthzModule } from './modules/authz/authz.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { CompaniesModule } from './modules/companies/companies.module';
import { HealthModule } from './modules/health/health.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { PurchasingModule } from './modules/purchasing/purchasing.module';
import { ReportsModule } from './modules/reports/reports.module';
import { SalesModule } from './modules/sales/sales.module';
import { SequenceModule } from './modules/sequences/sequence.module';
import { UsersModule } from './modules/users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
      load: [configuration],
      // .env.local wins over .env so a developer's overrides stay untracked.
      envFilePath: ['.env.local', '.env'],
    }),
    DatabaseModule,
    // Global, and deliberately underneath every domain: document numbering is
    // infrastructure, so purchasing and sales reach it without importing each
    // other.
    SequenceModule,
    HealthModule,
    /*
     * GLOBAL, and placed here — above every domain — because every domain
     * writes to it and none of them should have to import it. It depends on
     * nothing, so its position states "underneath everything" rather than
     * imposing an order.
     */
    AuditModule,
    UsersModule,
    CompaniesModule,
    // GUARD ORDER. Nest runs global guards in the order their APP_GUARD
    // providers are registered, which follows this import order:
    //
    //   AuthModule  -> JwtAuthGuard        who is calling
    //   AuthzModule -> CompanyContextGuard which company, and what may they do
    //               -> PermissionsGuard    is that enough for this route
    //
    // Swapping these two imports breaks the chain silently: the company guard
    // would run before anyone is authenticated and find no user.
    AuthModule,
    AuthzModule,
    // Imported after AuthzModule so the guard chain is already registered.
    // Order does not matter for a module that registers no APP_GUARD of its
    // own, but keeping the catalog last states the dependency direction.
    CatalogModule,
    // Depends on the catalog and nothing else. Purchase and sale modules depend
    // on THIS one rather than the reverse.
    /*
     * BEFORE InventoryModule, because inventory imports it.
     *
     * Notifications depend on companies and users only. Inventory hands them a
     * plain `StockTransition` after a mutation commits, so the dependency runs
     * inventory -> notifications and never the other way — the same direction
     * purchasing and sales point at inventory.
     */
    NotificationsModule,
    InventoryModule,
    // Depends on inventory: receiving a delivery calls the inventory engine
    // inside the purchase transaction. Never the other way round.
    PurchasingModule,
    // Also depends on inventory, and on nothing in purchasing. Fulfilling a sale
    // calls the inventory engine inside the sale's transaction, never the
    // reverse.
    SalesModule,
    // LAST, and read-only. Reporting depends on every domain above it and
    // nothing depends on reporting — which is what makes it safe to have it
    // read across module boundaries. It registers no schema and creates no
    // collection; it reads the models the other modules export.
    ReportsModule,
  ],
  providers: [
    // Registered as DI providers rather than app.useGlobal*() so they can
    // inject services and be overridden in tests.
    {
      provide: APP_PIPE,
      useFactory: (): ValidationPipe => new ValidationPipe(validationPipeOptions),
    },
    /*
     * Rate limiting.
     *
     * The STORE is a singleton provider so every guard instance shares one set
     * of counters — a per-request store would count nothing.
     *
     * The GUARD spends the budget before the handler, which is the point: a
     * throttled login must not reach bcrypt. The INTERCEPTOR hands the budget
     * back when a policy counts only failures. See `rate-limit.guard.ts`.
     */
    RateLimitStore,
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_INTERCEPTOR, useClass: RateLimitRefundInterceptor },

    // ORDER MATTERS. Nest runs interceptors outermost-first in registration
    // order, so the logger wraps the responder and its duration covers the
    // whole handler rather than a fraction of it.
    { provide: APP_INTERCEPTOR, useClass: RequestLoggingInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule implements NestModule {
  /**
   * The request id is assigned in middleware rather than in an interceptor so
   * that a request rejected by body-parser — an oversized payload, malformed
   * JSON — still has one. Those are exactly the failures that need correlating.
   */
  configure(consumer: MiddlewareConsumer): void {
    /*
     * ORDER: headers, then the request id, then the payload shape check.
     *
     * Headers first so even a request this chain refuses still carries them.
     * The id before the payload guard so a rejected payload is still traceable
     * to a log line. The payload guard LAST of the three, because it is the
     * only one that can throw — and it must throw after the id exists.
     */
    consumer
      .apply(SecurityHeadersMiddleware, RequestContextMiddleware, PayloadGuardMiddleware)
      .forRoutes('*');
  }
}
