import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CatalogModule } from '@/modules/catalog/catalog.module';
import { NotificationsModule } from '@/modules/notifications/notifications.module';
import { UsersModule } from '@/modules/users/users.module';

import { InventoryController } from './inventory.controller';
import { InventoryQueryService } from './inventory-query.service';
import { InventoryWriteService } from './inventory-write.service';
import {
  InventoryMovement,
  InventoryMovementSchema,
} from './schemas/inventory-movement.schema';
import { Inventory, InventorySchema } from './schemas/inventory.schema';
import { StockTransfer, StockTransferSchema } from './schemas/stock-transfer.schema';
import { TransactionService } from './transaction.service';

/**
 * The inventory engine: current stock positions and the ledger that explains
 * them.
 *
 * DEPENDS ON the catalog (to resolve and tenant-check variants) and on users (to
 * name the actor on a movement). Depends on NOTHING ELSE — in particular not on
 * purchases or sales, which do not exist yet. The dependency runs the other way:
 * Phase 6 and 7 will import this module and call InventoryWriteService rather
 * than doing stock arithmetic of their own.
 *
 * Both services are exported for exactly that reason. See the integration
 * contract in docs/inventory.md.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Inventory.name, schema: InventorySchema },
      { name: InventoryMovement.name, schema: InventoryMovementSchema },
      { name: StockTransfer.name, schema: StockTransferSchema },
    ]),
    // Brings the ProductVariant and Product models, so a variant can be
    // resolved and tenant-checked without this module redeclaring the schemas.
    CatalogModule,
    UsersModule,
    // Low-stock alerting (Phase 12). The dependency points THIS way on purpose:
    // inventory announces a state transition, notifications decides who hears
    // about it. Notifications knows nothing about stock, so it can never be the
    // reason a stock write fails.
    NotificationsModule,
  ],
  controllers: [InventoryController],
  providers: [TransactionService, InventoryWriteService, InventoryQueryService],
  exports: [InventoryWriteService, InventoryQueryService, TransactionService, MongooseModule],
})
export class InventoryModule {}
