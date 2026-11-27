import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CatalogModule } from '@/modules/catalog/catalog.module';
import { InventoryModule } from '@/modules/inventory/inventory.module';
import { UsersModule } from '@/modules/users/users.module';

import { PurchaseOrdersService } from './purchase-orders.service';
import { PurchaseReceivingService } from './purchase-receiving.service';
import { PurchaseReturnsService } from './purchase-returns.service';
import { PurchaseReturn, PurchaseReturnSchema } from './schemas/purchase-return.schema';
import { PurchasingViewService } from './purchasing-view.service';
import {
  PurchaseOrdersController,
  SuppliersController,
} from './purchasing.controller';
import {
  PurchaseOrder,
  PurchaseOrderSchema,
} from './schemas/purchase-order.schema';
import {
  PurchaseReceipt,
  PurchaseReceiptSchema,
} from './schemas/purchase-receipt.schema';
import { Supplier, SupplierSchema } from './schemas/supplier.schema';
import { SuppliersService } from './suppliers.service';

/**
 * Purchasing: suppliers, purchase orders, and receiving.
 *
 * DEPENDS ON THE INVENTORY MODULE, and the direction of that arrow is the whole
 * architecture. Receiving does not change stock itself — it opens a transaction
 * and hands the session to `InventoryWriteService`, which remains the only
 * owner of a quantity anywhere in the application. Nothing in this module
 * imports an inventory schema or writes an inventory collection, and it must
 * stay that way; Phase 7's sales module will depend on inventory the same way.
 *
 * Also depends on the catalog (to resolve and tenant-check variants) and on
 * users (to name the person who received a delivery).
 *
 * Nothing here registers a guard: the Phase 3 pipeline is already global, so
 * every route is authenticated, company-scoped and permission-checked by virtue
 * of existing. See `docs/tenancy.md`.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Supplier.name, schema: SupplierSchema },
      { name: PurchaseOrder.name, schema: PurchaseOrderSchema },
      { name: PurchaseReceipt.name, schema: PurchaseReceiptSchema },
      { name: PurchaseReturn.name, schema: PurchaseReturnSchema },
    ]),
    // Brings InventoryWriteService and TransactionService, plus the Inventory
    // and InventoryMovement models the view layer reads back through.
    InventoryModule,
    // Brings ProductVariant and Product, so variants can be resolved and
    // tenant-checked without redeclaring the schemas.
    CatalogModule,
    UsersModule,
  ],
  controllers: [SuppliersController, PurchaseOrdersController],
  providers: [
    SuppliersService,
    PurchaseOrdersService,
    PurchaseReceivingService,
    PurchaseReturnsService,
    PurchasingViewService,
  ],
  // Exported for Phase 7 and for the seed scripts. A future sales module has no
  // business writing purchase orders, but reporting will need to read them.
  exports: [SuppliersService, PurchaseOrdersService, PurchaseReceivingService, MongooseModule],
})
export class PurchasingModule {}
