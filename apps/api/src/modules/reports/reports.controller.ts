import { Controller, Get, Query } from '@nestjs/common';

import type { PaginatedResult } from '@/common';
import type { CompanyContext } from '@/modules/authz/authz.types';
import {
  CurrentCompany,
  CurrentPermissions,
} from '@/modules/authz/decorators/current-company.decorator';
import { RequirePermissions } from '@/modules/authz/decorators/require-permissions.decorator';
import type { Permission } from '@/modules/authz/permissions';

import { ActivityService } from './activity.service';
import {
  ActivityQueryDto,
  DEFAULT_RANKING_LIMIT,
  NoPeriodQueryDto,
  ReportPeriodQueryDto,
  TopCustomersQueryDto,
  TopCustomersSort,
  TopProductsGroupBy,
  TopProductsQueryDto,
  TopProductsSort,
  TrendQueryDto,
} from './dto/reports-request.dto';
import type {
  ActivityEntryView,
  CustomerKpiView,
  DashboardView,
  InventorySummaryView,
  MovementSummaryView,
  MovementTrendView,
  OverviewTrendView,
  ProductKpiView,
  PurchaseKpiView,
  PurchaseTrendView,
  SalesKpiView,
  SalesTrendView,
  StockedVariantView,
  TopCustomersView,
  TopProductsView,
} from './dto/reports-response.dto';
import { DashboardService, toPeriodView } from './dashboard.service';
import { InventoryReportService } from './inventory-report.service';
import { ProductReportService } from './product-report.service';
import { PurchaseReportService } from './purchase-report.service';
import { resolveBucket } from './report-period';
import { resolvePeriodFromQuery } from './resolve-period';
import { SalesReportService } from './sales-report.service';

/** How many variants the inventory report's "where is the stock" list shows. */
const TOP_STOCKED_LIMIT = 10;

/**
 * Reporting, served under the `api/v1` prefix.
 *
 * EVERY ROUTE IS A GET AND EVERY ONE IS READ-ONLY. There is no POST, PATCH or
 * DELETE here and there must never be: a report is a projection of the
 * transactional domains, not a second place to change them. The services behind
 * these handlers inject Mongoose models and nothing else — no write service is
 * reachable from this file, which is a stronger guarantee than a convention.
 *
 * COMPANY SCOPE comes from the `X-Company-Id` header via CompanyContextGuard,
 * which verifies membership before any handler runs. No method accepts a company
 * id and none could — there is no parameter for it. That matters more here than
 * anywhere else in the application: a report is a company's entire commercial
 * position in one response, so the tenant filter is the only thing between two
 * businesses.
 *
 * NO PLATFORM BYPASS. A SUPER_ADMIN who is not a member of the company holds
 * only `company:read` and `company:manage_users` there, so every route below
 * refuses them. See SUPER_ADMIN_COMPANY_PERMISSIONS.
 *
 * PERMISSIONS ARE CHOSEN BY WHAT THE RESPONSE DISCLOSES, not by which screen
 * shows it. `report:read` gates the surface as a whole; the second permission
 * names the commercial fact being handed over. So the top-selling ranking asks
 * for `report:sales` — its numbers are sales value — even though the product
 * report is where it appears.
 *
 * @see docs/reports.md
 */
@Controller('reports')
export class ReportsController {
  constructor(
    private readonly dashboardService: DashboardService,
    private readonly sales: SalesReportService,
    private readonly purchases: PurchaseReportService,
    private readonly inventory: InventoryReportService,
    private readonly products: ProductReportService,
    private readonly activity: ActivityService,
  ) {}

  /* ------------------------------------------------------------------ */
  /* Dashboard                                                          */
  /* ------------------------------------------------------------------ */

  /**
   * The morning screen.
   *
   * The one route whose RESPONSE SHAPE depends on the caller: sections the
   * caller may not see are absent rather than zeroed, because a zero is a claim
   * and an absence is not. See `DashboardService`.
   */
  @RequirePermissions('report:read', 'report:dashboard')
  @Get('dashboard')
  async dashboard(
    @CurrentCompany() company: CompanyContext,
    @CurrentPermissions() permissions: ReadonlySet<Permission>,
    @Query() query: ReportPeriodQueryDto,
  ): Promise<DashboardView> {
    // One instant for the whole request, so the period, the comparison and the
    // "generated at" stamp cannot straddle a tick.
    const now = new Date();
    const period = resolvePeriodFromQuery(query, now);

    return this.dashboardService.build(company, period, permissions, now);
  }

  /* ------------------------------------------------------------------ */
  /* Sales                                                              */
  /* ------------------------------------------------------------------ */

  @RequirePermissions('report:read', 'report:sales')
  @Get('sales/summary')
  async salesSummary(
    @CurrentCompany() company: CompanyContext,
    @Query() query: ReportPeriodQueryDto,
  ): Promise<{ period: ReturnType<typeof toPeriodView>; kpi: SalesKpiView }> {
    const period = resolvePeriodFromQuery(query, new Date());
    return { period: toPeriodView(period), kpi: await this.sales.kpi(company, period) };
  }

  @RequirePermissions('report:read', 'report:sales')
  @Get('sales/trend')
  async salesTrend(
    @CurrentCompany() company: CompanyContext,
    @Query() query: TrendQueryDto,
  ): Promise<SalesTrendView> {
    const now = new Date();
    const period = resolvePeriodFromQuery(query, now);
    // Coarsened if the requested bucket would produce more points than a phone
    // can draw, and the response says which bucket was actually used.
    const bucket = resolveBucket(period, query.bucket);

    return {
      period: toPeriodView(period),
      bucket,
      points: await this.sales.trend(company, period, bucket, now),
    };
  }

  /* ------------------------------------------------------------------ */
  /* Purchases                                                          */
  /* ------------------------------------------------------------------ */

  @RequirePermissions('report:read', 'report:purchases')
  @Get('purchases/summary')
  async purchasesSummary(
    @CurrentCompany() company: CompanyContext,
    @Query() query: ReportPeriodQueryDto,
  ): Promise<{ period: ReturnType<typeof toPeriodView>; kpi: PurchaseKpiView }> {
    const period = resolvePeriodFromQuery(query, new Date());
    return { period: toPeriodView(period), kpi: await this.purchases.kpi(company, period) };
  }

  @RequirePermissions('report:read', 'report:purchases')
  @Get('purchases/trend')
  async purchasesTrend(
    @CurrentCompany() company: CompanyContext,
    @Query() query: TrendQueryDto,
  ): Promise<PurchaseTrendView> {
    const now = new Date();
    const period = resolvePeriodFromQuery(query, now);
    const bucket = resolveBucket(period, query.bucket);

    return {
      period: toPeriodView(period),
      bucket,
      points: await this.purchases.trend(company, period, bucket, now),
    };
  }

  /* ------------------------------------------------------------------ */
  /* Overview comparison                                                */
  /* ------------------------------------------------------------------ */

  /**
   * Sales and purchases on one axis.
   *
   * BOTH SERIES ARE ACTUALS. Sales are measured when goods left, purchases when
   * goods arrived — two events of the same kind. Plotting sales against ORDERED
   * purchase value would put a realisation next to a promise and make a month
   * with one big order look catastrophic.
   *
   * There is no third series holding the difference. See `OverviewTrendPointView`
   * for why that absence is deliberate.
   */
  @RequirePermissions('report:read', 'report:sales', 'report:purchases')
  @Get('overview/trend')
  async overviewTrend(
    @CurrentCompany() company: CompanyContext,
    @Query() query: TrendQueryDto,
  ): Promise<OverviewTrendView> {
    const now = new Date();
    const period = resolvePeriodFromQuery(query, now);
    const bucket = resolveBucket(period, query.bucket);

    // The same period and the same bucket for both, so the two series share a
    // skeleton and every point lines up.
    const [salesByBucket, purchasesByBucket] = await Promise.all([
      this.sales.subtotalSeries(company, period, bucket, now),
      this.purchases.subtotalSeries(company, period, bucket, now),
    ]);

    return {
      period: toPeriodView(period),
      bucket,
      points: [...salesByBucket.entries()].map(([bucketStart, salesSubtotalPaise]) => ({
        bucketStart,
        salesSubtotalPaise,
        purchaseSubtotalPaise: purchasesByBucket.get(bucketStart) ?? 0,
      })),
    };
  }

  /* ------------------------------------------------------------------ */
  /* Rankings                                                           */
  /* ------------------------------------------------------------------ */

  @RequirePermissions('report:read', 'report:sales')
  @Get('products/top-selling')
  async topSelling(
    @CurrentCompany() company: CompanyContext,
    @Query() query: TopProductsQueryDto,
  ): Promise<TopProductsView> {
    const period = resolvePeriodFromQuery(query, new Date());
    const groupBy = query.groupBy ?? TopProductsGroupBy.PRODUCT;
    const sortBy = query.sortBy ?? TopProductsSort.UNITS;

    return {
      period: toPeriodView(period),
      groupBy,
      sortBy,
      rows: await this.sales.topProducts(
        company,
        period,
        groupBy,
        sortBy,
        query.limit ?? DEFAULT_RANKING_LIMIT,
      ),
    };
  }

  /**
   * Who bought most.
   *
   * Needs BOTH permissions because it discloses both: who the company's
   * customers are, and what they spend.
   */
  @RequirePermissions('report:read', 'report:customers', 'report:sales')
  @Get('customers/top')
  async topCustomers(
    @CurrentCompany() company: CompanyContext,
    @Query() query: TopCustomersQueryDto,
  ): Promise<TopCustomersView> {
    const period = resolvePeriodFromQuery(query, new Date());
    const sortBy = query.sortBy ?? TopCustomersSort.SUBTOTAL;

    const [rows, customerKpi] = await Promise.all([
      this.sales.topCustomers(company, period, sortBy, query.limit ?? DEFAULT_RANKING_LIMIT),
      this.sales.customerKpi(company, period),
    ]);

    return {
      period: toPeriodView(period),
      sortBy,
      rows,
      // Returned alongside so the ranking is honest about what it omits: these
      // sales happened and are simply not attributable to anybody. With the
      // value as well as the count, the ranking's money and the period's total
      // can be reconciled instead of leaving an unexplained shortfall.
      walkInOrders: customerKpi.walkInOrders,
      walkInSubtotalPaise: customerKpi.walkInSubtotalPaise,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Inventory                                                          */
  /* ------------------------------------------------------------------ */

  /**
   * Current stock. TAKES NO PERIOD, because there is no stock history to
   * report against — see `InventoryReportService.summary`.
   */
  @RequirePermissions('report:read', 'report:inventory')
  @Get('inventory/summary')
  async inventorySummary(
    @CurrentCompany() company: CompanyContext,
    // Declared, though it holds nothing, so that a `?from=...` is REFUSED rather
    // than accepted and ignored. See `NoPeriodQueryDto`.
    @Query() _query: NoPeriodQueryDto,
  ): Promise<InventorySummaryView> {
    return this.inventory.summary(company);
  }

  @RequirePermissions('report:read', 'report:inventory')
  @Get('inventory/movements-summary')
  async movementsSummary(
    @CurrentCompany() company: CompanyContext,
    @Query() query: ReportPeriodQueryDto,
  ): Promise<MovementSummaryView> {
    const period = resolvePeriodFromQuery(query, new Date());
    return this.inventory.movementSummary(company, period, toPeriodView(period));
  }

  @RequirePermissions('report:read', 'report:inventory')
  @Get('inventory/movements-trend')
  async movementsTrend(
    @CurrentCompany() company: CompanyContext,
    @Query() query: TrendQueryDto,
  ): Promise<MovementTrendView> {
    const now = new Date();
    const period = resolvePeriodFromQuery(query, now);
    const bucket = resolveBucket(period, query.bucket);

    return {
      period: toPeriodView(period),
      bucket,
      points: await this.inventory.movementTrend(company, period, bucket, now),
    };
  }

  @RequirePermissions('report:read', 'report:inventory')
  @Get('inventory/top-stocked')
  async topStocked(
    @CurrentCompany() company: CompanyContext,
    // Current state, like the summary above — and refuses a period for the same
    // reason.
    @Query() _query: NoPeriodQueryDto,
  ): Promise<{ rows: StockedVariantView[] }> {
    return { rows: await this.inventory.topStockedVariants(company, TOP_STOCKED_LIMIT) };
  }

  /* ------------------------------------------------------------------ */
  /* Catalog and customers                                              */
  /* ------------------------------------------------------------------ */

  @RequirePermissions('report:read', 'report:products')
  @Get('products/summary')
  async productsSummary(
    @CurrentCompany() company: CompanyContext,
    @Query() query: ReportPeriodQueryDto,
  ): Promise<{ period: ReturnType<typeof toPeriodView>; kpi: ProductKpiView }> {
    const period = resolvePeriodFromQuery(query, new Date());
    return { period: toPeriodView(period), kpi: await this.products.kpi(company, period) };
  }

  @RequirePermissions('report:read', 'report:customers')
  @Get('customers/summary')
  async customersSummary(
    @CurrentCompany() company: CompanyContext,
    @Query() query: ReportPeriodQueryDto,
  ): Promise<{ period: ReturnType<typeof toPeriodView>; kpi: CustomerKpiView }> {
    const period = resolvePeriodFromQuery(query, new Date());
    return { period: toPeriodView(period), kpi: await this.sales.customerKpi(company, period) };
  }

  /* ------------------------------------------------------------------ */
  /* Activity                                                           */
  /* ------------------------------------------------------------------ */

  /**
   * What happened recently, from three domains in one normalised shape.
   *
   * PAGINATED AND BOUNDED. The feed exposes the most recent 200 events; older
   * records live in the sales, purchase and movement histories, which are
   * indexed for deep paging in a way an n-way merge cannot be. See
   * `MAX_ACTIVITY_WINDOW`.
   */
  @RequirePermissions('report:read', 'report:activity')
  @Get('activity')
  async recentActivity(
    @CurrentCompany() company: CompanyContext,
    @Query() query: ActivityQueryDto,
  ): Promise<PaginatedResult<ActivityEntryView>> {
    const period = resolvePeriodFromQuery(query, new Date());

    return this.activity.feed(company, period, {
      page: query.page,
      limit: query.limit,
      kind: query.kind,
    });
  }
}
