import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CatalogModule } from '@/modules/catalog/catalog.module';
import { InventoryModule } from '@/modules/inventory/inventory.module';
import { UsersModule } from '@/modules/users/users.module';

import { CustomersService } from './customers.service';
import { SalesFulfillmentService } from './sales-fulfillment.service';
import { SalesViewService } from './sales-view.service';
import { CustomersController, SalesController } from './sales.controller';
import { SalesService } from './sales.service';
import { Customer, CustomerSchema } from './schemas/customer.schema';
import { Sale, SaleSchema } from './schemas/sale.schema';

/**
 * Sales: customers, sales orders, fulfilment and returns.
 *
 * DEPENDS ON THE INVENTORY MODULE, and the direction of that arrow is the whole
 * architecture. Fulfilment does not change stock itself — it opens a transaction
 * and hands the session to `InventoryWriteService`, which remains the only owner
 * of a quantity anywhere in the application. Nothing in this module imports an
 * inventory schema or writes an inventory collection, and it must stay that way.
 *
 * DOES NOT DEPEND ON PURCHASING, and purchasing does not depend on this. They
 * are siblings that share the inventory engine underneath and the sequence
 * service beside them; neither knows the other exists.
 *
 * Nothing here registers a guard: the Phase 3 pipeline is already global, so
 * every route is authenticated, company-scoped and permission-checked by virtue
 * of existing. See `docs/tenancy.md`.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Customer.name, schema: CustomerSchema },
      { name: Sale.name, schema: SaleSchema },
    ]),
    // Brings InventoryWriteService and TransactionService, plus the Inventory
    // and InventoryMovement models the view layer reads back through.
    InventoryModule,
    // Brings ProductVariant and Product, so variants can be resolved and
    // tenant-checked without redeclaring the schemas.
    CatalogModule,
    UsersModule,
  ],
  controllers: [CustomersController, SalesController],
  providers: [CustomersService, SalesService, SalesFulfillmentService, SalesViewService],
  // Exported for the seed scripts, and for whatever reporting phase comes next.
  exports: [CustomersService, SalesService, SalesFulfillmentService, MongooseModule],
})
export class SalesModule {}
