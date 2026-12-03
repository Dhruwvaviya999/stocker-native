import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import type { PaginatedResult } from '@/common';
import { CurrentUser } from '@/modules/auth/decorators/current-user.decorator';
import type { CompanyContext } from '@/modules/authz/authz.types';
import { CurrentCompany } from '@/modules/authz/decorators/current-company.decorator';
import { RequirePermissions } from '@/modules/authz/decorators/require-permissions.decorator';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';

import {
  InventoryQueryDto,
  LowStockQueryDto,
  MovementQueryDto,
  OpeningStockDto,
  ReorderSettingsDto,
  StockAdjustmentDto,
  StockInDto,
  StockOutDto,
  StockReturnDto,
  StockTransferBatchDto,
  StockTransferDto,
  TransferQueryDto,
} from './dto/inventory-request.dto';
import type {
  InventoryDetailView,
  InventoryMovementView,
  InventoryView,
  StockMutationResult,
  StockTransferResult,
  StockTransferView,
} from './dto/inventory-response.dto';
import { InventoryQueryService } from './inventory-query.service';
import type { StockOperationOutcome } from './inventory-write.service';
import { InventoryWriteService } from './inventory-write.service';

/**
 * The inventory engine's HTTP surface.
 *
 * NOT A CRUD CONTROLLER, and the shape of it is the point. There is no
 * `PATCH /inventory/:id` and no way to set a quantity to a number — every route
 * that changes stock is a named OPERATION with its own permission, and the
 * server decides what the resulting quantity is. A client can say "twelve units
 * arrived"; it cannot say "the quantity is now 500".
 *
 * That is section 2's requirement, and it is what makes the ledger trustworthy:
 * if a quantity could be assigned directly there would be changes with no cause
 * recorded, and the history would have gaps nobody could explain.
 *
 * COMPANY SCOPE comes from the `X-Company-Id` header via CompanyContextGuard,
 * which verifies membership before any handler here runs. THE ACTOR comes from
 * the authenticated request. Neither is expressible in a payload.
 *
 * Served under the `api/v1` prefix.
 */
@Controller('inventory')
export class InventoryController {
  constructor(
    private readonly writes: InventoryWriteService,
    private readonly queries: InventoryQueryService,
  ) {}

  /* ---------------------------------------------------------------------- */
  /* Reads                                                                  */
  /* ---------------------------------------------------------------------- */

  @RequirePermissions('inventory:read')
  @Get()
  list(
    @CurrentCompany() company: CompanyContext,
    @Query() query: InventoryQueryDto,
  ): Promise<PaginatedResult<InventoryView>> {
    return this.queries.list(company, query);
  }

  /**
   * Positions that need attention: LOW or OUT_OF_STOCK, emptiest first.
   *
   * `inventory:read`, NOT `inventory:reorder_settings`. Seeing what is running
   * out is the job of everybody on the floor; deciding the threshold at which
   * it counts as running out is a supervisory act. Section 39 separates the
   * two, and this is where the separation is visible.
   *
   * Declared before `:id`, like every other literal segment on this controller.
   */
  @RequirePermissions('inventory:read')
  @Get('low-stock')
  lowStock(
    @CurrentCompany() company: CompanyContext,
    @Query() query: LowStockQueryDto,
  ): Promise<PaginatedResult<InventoryView>> {
    return this.queries.lowStock(company, query);
  }

  /**
   * Declared BEFORE `:id` so the literal segment is matched first — otherwise
   * Express would read "movements" as an inventory id.
   */
  @RequirePermissions('inventory:history')
  @Get('movements')
  listMovements(
    @CurrentCompany() company: CompanyContext,
    @Query() query: MovementQueryDto,
  ): Promise<PaginatedResult<InventoryMovementView>> {
    return this.queries.listMovements(company, query);
  }

  /**
   * Transfer records, newest first. `inventory:history`, like the ledger they
   * summarise. Declared before `:id` for the same reason as `movements`.
   */
  @RequirePermissions('inventory:history')
  @Get('transfers')
  listTransfers(
    @CurrentCompany() company: CompanyContext,
    @Query() query: TransferQueryDto,
  ): Promise<PaginatedResult<StockTransferView>> {
    return this.queries.listTransfers(company, query);
  }

  @RequirePermissions('inventory:history')
  @Get('transfers/:transferId')
  transferDetail(
    @CurrentCompany() company: CompanyContext,
    @Param('transferId') transferId: string,
  ): Promise<StockTransferView> {
    return this.queries.findTransfer(company, transferId);
  }

  /**
   * Every location a variant is held at.
   *
   * What the stock-out and transfer forms read before they let somebody enter a
   * quantity: availability has to come from the server, not from a number the
   * screen happened to be showing.
   */
  @RequirePermissions('inventory:read')
  @Get('variants/:variantId/positions')
  positionsForVariant(
    @CurrentCompany() company: CompanyContext,
    @Param('variantId') variantId: string,
  ): Promise<InventoryView[]> {
    return this.queries.findPositionsForVariant(company, variantId);
  }

  /**
   * One position's full history, paginated.
   *
   * `inventory:history`, NOT `inventory:read`, matching `/inventory/movements`.
   * The authority to read the ledger does not change because the route narrows
   * it to one position — somebody who may not see who moved what across the
   * company may not see it for one shelf either.
   *
   * Two segments, so it cannot collide with `:id` or with the literal
   * `movements` route above.
   */
  @RequirePermissions('inventory:history')
  @Get(':id/movements')
  positionMovements(
    @CurrentCompany() company: CompanyContext,
    @Param('id') id: string,
    @Query() query: MovementQueryDto,
  ): Promise<PaginatedResult<InventoryMovementView>> {
    return this.queries.listPositionMovements(company, id, query);
  }

  @RequirePermissions('inventory:read')
  @Get(':id')
  detail(
    @CurrentCompany() company: CompanyContext,
    @Param('id') id: string,
  ): Promise<InventoryDetailView> {
    return this.queries.findDetail(company, id);
  }

  /* ---------------------------------------------------------------------- */
  /* Reorder policy                                                         */
  /* ---------------------------------------------------------------------- */

  /**
   * Sets the reorder point, target and mute flag on one position.
   *
   * THE ONE PATCH ON THIS CONTROLLER, and it does not contradict the "no CRUD"
   * rule above: it cannot change a quantity. It changes the CONFIGURATION that
   * decides when the quantity is worth mentioning, which has no ledger to
   * corrupt and no cause to record.
   *
   * `PATCH` rather than `PUT` because the three fields are independently
   * settable and `null` already means something — see `ReorderSettingsDto`.
   */
  @RequirePermissions('inventory:reorder_settings')
  @Patch(':id/reorder-settings')
  async updateReorderSettings(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ReorderSettingsDto,
  ): Promise<InventoryDetailView> {
    await this.writes.updateReorderSettings(company, user, id, dto);

    // Re-read through the query service so the response is the SAME shape the
    // detail screen already renders, catalog join and recent movements
    // included. A settings save should not hand back a different-looking
    // position from the one the screen was showing a moment ago.
    return this.queries.findDetail(company, id);
  }

  /* ---------------------------------------------------------------------- */
  /* Operations                                                             */
  /* ---------------------------------------------------------------------- */

  /**
   * 200, not 201.
   *
   * A stock operation is not the creation of a resource at a new URL — it is a
   * change to a position that already conceptually exists, and it may well be a
   * replay that created nothing at all. `201 Created` would be a claim the
   * response cannot always honour.
   */
  @RequirePermissions('inventory:stock_in')
  @Post('stock-in')
  @HttpCode(HttpStatus.OK)
  async stockIn(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Body() dto: StockInDto,
  ): Promise<StockMutationResult> {
    return this.project(await this.writes.receiveStock(company, user, dto));
  }

  @RequirePermissions('inventory:stock_out')
  @Post('stock-out')
  @HttpCode(HttpStatus.OK)
  async stockOut(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Body() dto: StockOutDto,
  ): Promise<StockMutationResult> {
    return this.project(await this.writes.issueStock(company, user, dto));
  }

  @RequirePermissions('inventory:adjust')
  @Post('adjustments')
  @HttpCode(HttpStatus.OK)
  async adjust(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Body() dto: StockAdjustmentDto,
  ): Promise<StockMutationResult> {
    return this.project(await this.writes.adjustStock(company, user, dto));
  }

  /**
   * Counted stock for positions that have never existed, many in one go. The
   * same permission as an adjustment, because that is what each line records:
   * a person's count, with nobody's delivery behind it.
   */
  @RequirePermissions('inventory:adjust')
  @Post('opening-stock')
  @HttpCode(HttpStatus.OK)
  async openingStock(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Body() dto: OpeningStockDto,
  ): Promise<StockMutationResult> {
    return this.project(await this.writes.recordOpeningStock(company, user, dto));
  }

  @RequirePermissions('inventory:transfer')
  @Post('transfers')
  @HttpCode(HttpStatus.OK)
  async transfer(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Body() dto: StockTransferDto,
  ): Promise<StockTransferResult> {
    return this.queries.projectTransferOutcome(await this.writes.transferStock(company, user, dto));
  }

  /**
   * Several variants between the same two locations as ONE transfer under one
   * number. All lines land or none do; a short line is reported with its index.
   */
  @RequirePermissions('inventory:transfer')
  @Post('transfers/batch')
  @HttpCode(HttpStatus.OK)
  async transferBatch(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Body() dto: StockTransferBatchDto,
  ): Promise<StockTransferResult> {
    return this.queries.projectTransferOutcome(
      await this.writes.transferStockBatch(company, user, dto),
    );
  }

  @RequirePermissions('inventory:return')
  @Post('returns')
  @HttpCode(HttpStatus.OK)
  async returnStock(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Body() dto: StockReturnDto,
  ): Promise<StockMutationResult> {
    return this.project(await this.writes.returnStock(company, user, dto));
  }

  /**
   * Turns the write service's documents into the wire shape.
   *
   * The write service deals in documents on purpose, so Phase 6 and 7 can call
   * it without going through an HTTP projection. `projectOutcome` lives on the
   * query service because that is where the catalog and actor loaders are.
   */
  private project(outcome: StockOperationOutcome): Promise<StockMutationResult> {
    return this.queries.projectOutcome(outcome);
  }
}
