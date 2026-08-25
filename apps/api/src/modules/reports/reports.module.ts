import { Module } from '@nestjs/common';

import { CatalogModule } from '@/modules/catalog/catalog.module';
import { InventoryModule } from '@/modules/inventory/inventory.module';
import { PurchasingModule } from '@/modules/purchasing/purchasing.module';
import { SalesModule } from '@/modules/sales/sales.module';
import { UsersModule } from '@/modules/users/users.module';

import { ActivityService } from './activity.service';
import { DashboardService } from './dashboard.service';
import { InventoryReportService } from './inventory-report.service';
import { ProductReportService } from './product-report.service';
import { PurchaseReportService } from './purchase-report.service';
import { ReportsController } from './reports.controller';
import { SalesReportService } from './sales-report.service';

/**
 * Reporting: read-only projections of every other domain.
 *
 * IT REGISTERS NO SCHEMA OF ITS OWN, and that is the important thing about this
 * file. Every model it reads comes from the module that owns it, through the
 * `MongooseModule` each of those already exports. Re-declaring, say, `Sale` with
 * a second `forFeature` would compile, run, and quietly create a SEPARATE model
 * — with its own copy of the schema, missing whatever hooks and index
 * definitions the owning module had added since. The reports would then be built
 * on a subtly different view of the same collection.
 *
 * IT ALSO CREATES NO COLLECTION. Reports are projections, not a second source of
 * truth: there is no rollup table, no materialised summary and no cache. When a
 * figure here disagrees with the transactional screens, the figure is wrong —
 * there is no third possibility, which is exactly the property a reporting layer
 * should have.
 *
 * THE IMPORTS ARE FOR MODELS, NOT FOR SERVICES. Bringing in `SalesModule` also
 * brings `SalesFulfillmentService` into scope, and nothing here injects it —
 * see the note on `SalesReportService`. Reports read collections; they never
 * call a write path.
 *
 * Registered LAST in `AppModule` so every domain it reads is already
 * initialised, and after `AuthzModule` so the guard chain is in place.
 *
 * @see docs/reports.md
 */
@Module({
  imports: [
    // Sale and Customer.
    SalesModule,
    // PurchaseOrder and PurchaseReceipt.
    PurchasingModule,
    // Inventory and InventoryMovement.
    InventoryModule,
    // Product and ProductVariant, for the labels on every ranking.
    CatalogModule,
    // User, so an activity row can say who did it.
    UsersModule,
  ],
  controllers: [ReportsController],
  providers: [
    DashboardService,
    SalesReportService,
    PurchaseReportService,
    InventoryReportService,
    ProductReportService,
    ActivityService,
  ],
})
export class ReportsModule {}
