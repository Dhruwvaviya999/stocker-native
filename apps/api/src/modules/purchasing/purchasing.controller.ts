import {
  Body,
  Controller,
  Delete,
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
  CreatePurchaseOrderDto,
  CreateSupplierDto,
  PurchaseOrderQueryDto,
  ReceiptQueryDto,
  PurchaseReturnQueryDto,
  ReceivePurchaseOrderDto,
  ReturnPurchaseOrderDto,
  SetStatusDto,
  SupplierQueryDto,
  UpdatePurchaseOrderDto,
  UpdateSupplierDto,
} from './dto/purchasing-request.dto';
import {
  toSupplierView,
  type PurchaseOrderDetailView,
  type PurchaseOrderListItemView,
  type PurchaseReceiptView,
  type PurchaseReturnResultView,
  type PurchaseReturnView,
  type ReceivingResultView,
  type SupplierView,
} from './dto/purchasing-response.dto';
import { PurchaseOrdersService } from './purchase-orders.service';
import { PurchaseReceivingService } from './purchase-receiving.service';
import { PurchaseReturnsService } from './purchase-returns.service';
import { PurchasingViewService } from './purchasing-view.service';
import { SuppliersService } from './suppliers.service';

/**
 * Suppliers, served under the `api/v1` prefix.
 *
 * COMPANY SCOPE comes from the `X-Company-Id` header via CompanyContextGuard,
 * which verifies membership before any handler here runs. No method accepts a
 * company id, and none could — there is no parameter for it.
 *
 * DELETE MEANS DEACTIVATE, as it does throughout the catalog. A supplier named
 * on an old purchase order has to keep resolving, so nothing here removes a row.
 */
@Controller('suppliers')
export class SuppliersController {
  constructor(private readonly suppliers: SuppliersService) {}

  @RequirePermissions('supplier:create')
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateSupplierDto,
  ): Promise<SupplierView> {
    return toSupplierView(await this.suppliers.create(company, user, dto));
  }

  @RequirePermissions('supplier:read')
  @Get()
  async list(
    @CurrentCompany() company: CompanyContext,
    @Query() query: SupplierQueryDto,
  ): Promise<PaginatedResult<SupplierView>> {
    const page = await this.suppliers.list(company, query);
    return { items: page.items.map(toSupplierView), meta: page.meta };
  }

  @RequirePermissions('supplier:read')
  @Get(':id')
  async get(
    @CurrentCompany() company: CompanyContext,
    @Param('id') id: string,
  ): Promise<SupplierView> {
    return toSupplierView(await this.suppliers.findByIdOrThrow(company, id));
  }

  @RequirePermissions('supplier:update')
  @Patch(':id')
  async update(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateSupplierDto,
  ): Promise<SupplierView> {
    return toSupplierView(await this.suppliers.update(company, user, id, dto));
  }

  @RequirePermissions('supplier:update')
  @Patch(':id/status')
  async setStatus(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: SetStatusDto,
  ): Promise<SupplierView> {
    return toSupplierView(await this.suppliers.setStatus(company, user, id, dto.isActive));
  }

  /** Deactivates. Nothing is removed — see the class comment. */
  @RequirePermissions('supplier:delete')
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async deactivate(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ): Promise<SupplierView> {
    return toSupplierView(await this.suppliers.setStatus(company, user, id, false));
  }
}

/**
 * Purchase orders and receiving.
 *
 * ACTION-BASED, NOT CRUD, for everything that changes state. There is no way to
 * write a status: `/submit`, `/cancel` and `/receive` are the only routes that
 * change one, and each computes the new state itself. A client can say "these
 * goods arrived"; it cannot say "this order is now received".
 *
 * PERMISSIONS ARE PER OPERATION. Note in particular that receiving requires
 * `purchase:receive` and NOT `inventory:stock_in` — receiving is the sanctioned
 * path by which the purchasing module moves stock, and that authority is granted
 * in exactly one place. STAFF holds neither, by design.
 */
@Controller('purchase-orders')
export class PurchaseOrdersController {
  constructor(
    private readonly orders: PurchaseOrdersService,
    private readonly receiving: PurchaseReceivingService,
    private readonly returns: PurchaseReturnsService,
    private readonly views: PurchasingViewService,
  ) {}

  @RequirePermissions('purchase:read')
  @Get()
  async list(
    @CurrentCompany() company: CompanyContext,
    @Query() query: PurchaseOrderQueryDto,
  ): Promise<PaginatedResult<PurchaseOrderListItemView>> {
    const page = await this.orders.list(company, query);
    return {
      items: await this.views.projectOrderList(company, page.items),
      meta: page.meta,
    };
  }

  @RequirePermissions('purchase:read')
  @Get(':id')
  async get(
    @CurrentCompany() company: CompanyContext,
    @Param('id') id: string,
  ): Promise<PurchaseOrderDetailView> {
    const order = await this.orders.findByIdOrThrow(company, id);
    return this.views.projectOrderDetail(company, order);
  }

  /** The delivery history for one order. Its own permission — see section 46. */
  @RequirePermissions('purchase:history')
  @Get(':id/receipts')
  async listReceipts(
    @CurrentCompany() company: CompanyContext,
    @Param('id') id: string,
    @Query() query: ReceiptQueryDto,
  ): Promise<PaginatedResult<PurchaseReceiptView>> {
    // Resolved first, so a foreign or unknown order answers NOT_FOUND rather
    // than an empty history that reads as "nothing has arrived".
    await this.orders.findByIdOrThrow(company, id);

    const page = await this.receiving.listReceipts(company, id, query);
    return {
      items: await this.views.projectReceipts(company, page.items),
      meta: page.meta,
    };
  }

  /** Goods sent back to the supplier against one order. Same permission as receipts. */
  @RequirePermissions('purchase:history')
  @Get(':id/returns')
  async listReturns(
    @CurrentCompany() company: CompanyContext,
    @Param('id') id: string,
    @Query() query: PurchaseReturnQueryDto,
  ): Promise<PaginatedResult<PurchaseReturnView>> {
    await this.orders.findByIdOrThrow(company, id);

    const page = await this.returns.listReturns(company, id, query);
    return {
      items: await this.views.projectReturns(company, page.items),
      meta: page.meta,
    };
  }

  @RequirePermissions('purchase:create')
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Body() dto: CreatePurchaseOrderDto,
  ): Promise<PurchaseOrderDetailView> {
    const order = await this.orders.create(company, user, dto);
    return this.views.projectOrderDetail(company, order);
  }

  /** Drafts only. The service enforces it, conditionally — see `update`. */
  @RequirePermissions('purchase:update')
  @Patch(':id')
  async update(
    @CurrentCompany() company: CompanyContext,
    @Param('id') id: string,
    @Body() dto: UpdatePurchaseOrderDto,
  ): Promise<PurchaseOrderDetailView> {
    const order = await this.orders.update(company, id, dto);
    return this.views.projectOrderDetail(company, order);
  }

  /**
   * DRAFT → PENDING.
   *
   * 200, not 201: nothing is created, an existing document changes state.
   */
  @RequirePermissions('purchase:submit')
  @Post(':id/submit')
  @HttpCode(HttpStatus.OK)
  async submit(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ): Promise<PurchaseOrderDetailView> {
    const order = await this.orders.submit(company, user, id);
    return this.views.projectOrderDetail(company, order);
  }

  @RequirePermissions('purchase:cancel')
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  async cancel(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ): Promise<PurchaseOrderDetailView> {
    const order = await this.orders.cancel(company, user, id);
    return this.views.projectOrderDetail(company, order);
  }

  /**
   * Records a delivery and moves the stock it brought.
   *
   * 200, not 201: a receipt may well be a REPLAY that created nothing, and 201
   * would be a claim the response cannot always honour — the same reasoning as
   * the Phase 5 stock routes.
   */
  @RequirePermissions('purchase:receive')
  @Post(':id/receive')
  @HttpCode(HttpStatus.OK)
  async receive(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ReceivePurchaseOrderDto,
  ): Promise<ReceivingResultView> {
    const outcome = await this.receiving.receive(company, user, id, dto);

    const [receipts, order] = await Promise.all([
      this.views.projectReceipts(company, [outcome.receipt]),
      this.views.projectOrderDetail(company, outcome.order),
    ]);

    return {
      receipt: receipts[0]!,
      order,
      inventory: outcome.inventory.map((position) => ({
        id: position._id.toString(),
        variantId: position.variant.toString(),
        location: position.location,
        quantity: position.quantity,
      })),
      movementIds: outcome.movements.map((movement) => movement._id.toString()),
      replayed: outcome.replayed,
    };
  }

  /**
   * Sends received goods back to the supplier and takes the stock out.
   *
   * ADMIN and MANAGER (`purchase:return`). 200 rather than 201 for the same
   * reason as receiving: a repeat of the same request is a replay that creates
   * nothing.
   */
  @RequirePermissions('purchase:return')
  @Post(':id/returns')
  @HttpCode(HttpStatus.OK)
  async returnToSupplier(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ReturnPurchaseOrderDto,
  ): Promise<PurchaseReturnResultView> {
    const outcome = await this.returns.returnToSupplier(company, user, id, dto);

    const [purchaseReturns, order] = await Promise.all([
      this.views.projectReturns(company, [outcome.purchaseReturn]),
      this.views.projectOrderDetail(company, outcome.order),
    ]);

    return {
      purchaseReturn: purchaseReturns[0]!,
      order,
      inventory: outcome.inventory.map((position) => ({
        id: position._id.toString(),
        variantId: position.variant.toString(),
        location: position.location,
        quantity: position.quantity,
      })),
      movementIds: outcome.movements.map((movement) => movement._id.toString()),
      replayed: outcome.replayed,
    };
  }
}
