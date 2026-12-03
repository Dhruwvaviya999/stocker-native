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

import { CustomersService } from './customers.service';
import {
  CreateCustomerDto,
  CreateSaleDto,
  CustomerQueryDto,
  CustomerSalesQueryDto,
  SaleQueryDto,
  SaleStockEventDto,
  SetStatusDto,
  UpdateCustomerDto,
  UpdateSaleDto,
} from './dto/sales-request.dto';
import {
  toCustomerView,
  type CustomerView,
  type SaleDetailView,
  type SaleListItemView,
  type SaleStockResultView,
} from './dto/sales-response.dto';
import { SalesFulfillmentService } from './sales-fulfillment.service';
import { SalesViewService } from './sales-view.service';
import { SalesService } from './sales.service';

/**
 * Customers, served under the `api/v1` prefix.
 *
 * COMPANY SCOPE comes from the `X-Company-Id` header via CompanyContextGuard,
 * which verifies membership before any handler here runs. No method accepts a
 * company id, and none could — there is no parameter for it.
 *
 * DELETE MEANS DEACTIVATE, as throughout. A customer named on an old sale has to
 * keep resolving, so nothing here removes a row.
 */
@Controller('customers')
export class CustomersController {
  constructor(
    private readonly customers: CustomersService,
    private readonly sales: SalesService,
    private readonly views: SalesViewService,
  ) {}

  @RequirePermissions('customer:create')
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateCustomerDto,
  ): Promise<CustomerView> {
    return toCustomerView(await this.customers.create(company, user, dto));
  }

  @RequirePermissions('customer:read')
  @Get()
  async list(
    @CurrentCompany() company: CompanyContext,
    @Query() query: CustomerQueryDto,
  ): Promise<PaginatedResult<CustomerView>> {
    const page = await this.customers.list(company, query);
    return { items: page.items.map(toCustomerView), meta: page.meta };
  }

  @RequirePermissions('customer:read')
  @Get(':id')
  async get(
    @CurrentCompany() company: CompanyContext,
    @Param('id') id: string,
  ): Promise<CustomerView> {
    return toCustomerView(await this.customers.findByIdOrThrow(company, id));
  }

  /**
   * What this customer has bought.
   *
   * Gated on `sale:read` as well as `customer:read` — it is sales data, and
   * somebody who may see the customer list is not thereby entitled to every
   * transaction on it.
   */
  @RequirePermissions('customer:read', 'sale:read')
  @Get(':id/sales')
  async sales_(
    @CurrentCompany() company: CompanyContext,
    @Param('id') id: string,
    @Query() query: CustomerSalesQueryDto,
  ): Promise<PaginatedResult<SaleListItemView>> {
    const page = await this.sales.listForCustomer(company, id, query);
    return { items: await this.views.projectList(company, page.items), meta: page.meta };
  }

  @RequirePermissions('customer:update')
  @Patch(':id')
  async update(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateCustomerDto,
  ): Promise<CustomerView> {
    return toCustomerView(await this.customers.update(company, user, id, dto));
  }

  @RequirePermissions('customer:update')
  @Patch(':id/status')
  async setStatus(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: SetStatusDto,
  ): Promise<CustomerView> {
    return toCustomerView(await this.customers.setStatus(company, user, id, dto.isActive));
  }

  /** Deactivates. Nothing is removed — see the class comment. */
  @RequirePermissions('customer:delete')
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async deactivate(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ): Promise<CustomerView> {
    return toCustomerView(await this.customers.setStatus(company, user, id, false));
  }
}

/**
 * Sales.
 *
 * ACTION-BASED, NOT CRUD, for everything that changes state. There is no way to
 * write a status: `/confirm`, `/cancel`, `/fulfill` and `/return` are the only
 * routes that change one, and each computes the new state itself. A client can
 * say "these goods went out"; it cannot say "this sale is now fulfilled".
 *
 * PERMISSIONS ARE PER OPERATION. Note that fulfilment requires `sale:fulfill`,
 * which is the sanctioned path by which the sales module moves stock — the
 * single place that authority is granted, exactly as `purchase:receive` is for
 * purchasing.
 */
@Controller('sales')
export class SalesController {
  constructor(
    private readonly sales: SalesService,
    private readonly fulfillment: SalesFulfillmentService,
    private readonly views: SalesViewService,
  ) {}

  @RequirePermissions('sale:read')
  @Get()
  async list(
    @CurrentCompany() company: CompanyContext,
    @Query() query: SaleQueryDto,
  ): Promise<PaginatedResult<SaleListItemView>> {
    const page = await this.sales.list(company, query);
    return { items: await this.views.projectList(company, page.items), meta: page.meta };
  }

  @RequirePermissions('sale:read')
  @Get(':id')
  async get(
    @CurrentCompany() company: CompanyContext,
    @Param('id') id: string,
  ): Promise<SaleDetailView> {
    const sale = await this.sales.findByIdOrThrow(company, id);
    return this.views.projectDetail(company, sale);
  }

  @RequirePermissions('sale:create')
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateSaleDto,
  ): Promise<SaleDetailView> {
    const sale = await this.sales.create(company, user, dto);
    return this.views.projectDetail(company, sale);
  }

  /** Drafts only. The service enforces it, conditionally — see `update`. */
  @RequirePermissions('sale:update')
  @Patch(':id')
  async update(
    @CurrentCompany() company: CompanyContext,
    @Param('id') id: string,
    @Body() dto: UpdateSaleDto,
  ): Promise<SaleDetailView> {
    const sale = await this.sales.update(company, id, dto);
    return this.views.projectDetail(company, sale);
  }

  /**
   * DRAFT → CONFIRMED.
   *
   * 200, not 201: nothing is created, an existing document changes state. NO
   * STOCK MOVES — see `SaleStatus`.
   */
  @RequirePermissions('sale:confirm')
  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  async confirm(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ): Promise<SaleDetailView> {
    const sale = await this.sales.confirm(company, user, id);
    return this.views.projectDetail(company, sale);
  }

  @RequirePermissions('sale:cancel')
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  async cancel(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ): Promise<SaleDetailView> {
    const sale = await this.sales.cancel(company, user, id);
    return this.views.projectDetail(company, sale);
  }

  /**
   * CONFIRMED → FULFILLED. Issues the stock.
   *
   * 200, not 201: a fulfilment may well be a REPLAY that moved nothing, and 201
   * would be a claim the response cannot always honour — the same reasoning as
   * the Phase 5 stock routes and Phase 6 receiving.
   */
  @RequirePermissions('sale:fulfill')
  @Post(':id/fulfill')
  @HttpCode(HttpStatus.OK)
  async fulfill(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: SaleStockEventDto,
  ): Promise<SaleStockResultView> {
    return this.project(company, await this.fulfillment.fulfil(company, user, id, dto));
  }

  /** FULFILLED → RETURNED. Puts the stock back. */
  @RequirePermissions('sale:return')
  @Post(':id/return')
  @HttpCode(HttpStatus.OK)
  async returnSale(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: SaleStockEventDto,
  ): Promise<SaleStockResultView> {
    return this.project(company, await this.fulfillment.returnSale(company, user, id, dto));
  }

  private async project(
    company: CompanyContext,
    outcome: Awaited<ReturnType<SalesFulfillmentService['fulfil']>>,
  ): Promise<SaleStockResultView> {
    return {
      sale: await this.views.projectDetail(company, outcome.sale),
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
