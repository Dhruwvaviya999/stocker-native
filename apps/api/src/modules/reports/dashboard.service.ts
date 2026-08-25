import { Injectable } from '@nestjs/common';

import type { CompanyContext } from '@/modules/authz/authz.types';
import type { Permission } from '@/modules/authz/permissions';

import type { ComparisonView, DashboardView, PeriodView } from './dto/reports-response.dto';
import { InventoryReportService } from './inventory-report.service';
import { ProductReportService } from './product-report.service';
import { PurchaseReportService } from './purchase-report.service';
import { safeDivide } from './report-aggregation';
import { previousPeriod, type ReportPeriod } from './report-period';
import { SalesReportService } from './sales-report.service';

/**
 * The morning screen, composed from the domain report services.
 *
 * COMPOSED, NOT COMPUTED. Every figure here comes from the same service that
 * serves the corresponding full report, so the dashboard's sales total and the
 * sales report's sales total cannot disagree — they are the same query. A
 * dashboard with its own pipelines would be a second definition of every metric,
 * and second definitions drift.
 *
 * THE RESPONSE SHAPE DEPENDS ON THE CALLER'S PERMISSIONS, and sections are
 * OMITTED rather than zeroed. That distinction matters more than it looks: a
 * `sales` block full of zeros tells a shop-floor user the company sold nothing
 * today, which is a lie the client cannot detect. An absent key tells them
 * nothing at all, which is the truth.
 *
 * It also means the dashboard is safe to grant broadly. STAFF holding
 * `report:dashboard` without `report:sales` gets stock, activity and catalog
 * counts and no commercial summary — the same line the permission matrix draws,
 * enforced inside the response as well as at its door.
 *
 * @see docs/reports.md
 */
@Injectable()
export class DashboardService {
  constructor(
    private readonly sales: SalesReportService,
    private readonly purchases: PurchaseReportService,
    private readonly inventory: InventoryReportService,
    private readonly products: ProductReportService,
  ) {}

  async build(
    context: CompanyContext,
    period: ReportPeriod,
    permissions: ReadonlySet<Permission>,
    now: Date,
  ): Promise<DashboardView> {
    const previous = previousPeriod(period);

    const may = (permission: Permission): boolean => permissions.has(permission);

    /*
     * Every section runs concurrently, and every section that the caller may not
     * see is never queried at all. Withholding it at render time would still
     * have paid for the aggregation — and on a dashboard that is the difference
     * between five queries and twelve.
     */
    const [
      salesNow,
      salesBefore,
      purchasesNow,
      purchasesBefore,
      inventorySummary,
      productKpi,
      customerKpi,
    ] = await Promise.all([
      may('report:sales') ? this.sales.kpi(context, period) : null,
      may('report:sales') ? this.sales.kpi(context, previous) : null,
      may('report:purchases') ? this.purchases.kpi(context, period) : null,
      may('report:purchases') ? this.purchases.kpi(context, previous) : null,
      may('report:inventory') ? this.inventory.summary(context) : null,
      may('report:products') ? this.products.kpi(context, period) : null,
      may('report:customers') ? this.sales.customerKpi(context, period) : null,
    ]);

    const view: DashboardView = {
      period: toPeriodView(period),
      comparedTo: toPeriodView(previous),
      // The server's own clock, so the client can show "updated just now"
      // against something real rather than against when the component mounted.
      generatedAt: now.toISOString(),
    };

    if (salesNow !== null && salesBefore !== null) {
      view.sales = {
        kpi: salesNow,
        orders: compare(salesNow.fulfilledOrders, salesBefore.fulfilledOrders),
        subtotalPaise: compare(salesNow.salesSubtotalPaise, salesBefore.salesSubtotalPaise),
        units: compare(salesNow.unitsSold, salesBefore.unitsSold),
      };
    }

    if (purchasesNow !== null && purchasesBefore !== null) {
      view.purchases = {
        kpi: purchasesNow,
        receivedUnits: compare(purchasesNow.received.units, purchasesBefore.received.units),
        receivedSubtotalPaise: compare(
          purchasesNow.received.subtotalPaise,
          purchasesBefore.received.subtotalPaise,
        ),
      };
    }

    if (inventorySummary !== null) view.inventory = inventorySummary;
    if (productKpi !== null) view.products = productKpi;
    if (customerKpi !== null) view.customers = customerKpi;

    return view;
  }
}

export function toPeriodView(period: ReportPeriod): PeriodView {
  return {
    from: period.from.toISOString(),
    to: period.to.toISOString(),
    tzOffsetMinutes: period.tzOffsetMinutes,
  };
}

/**
 * This period against the one before it.
 *
 * `changePercent` IS NULL WHEN THE BASELINE IS ZERO, and that null travels all
 * the way to the screen. The alternatives are all worse: dividing by zero gives
 * Infinity, clamping gives a fake 100%, and substituting zero claims nothing
 * changed when in fact everything did. A first week of trading is not "up 100%"
 * — it has nothing to be up from, and the client says so in words.
 *
 * The comparison is honest in the other direction too: `previous` is the SAME
 * LENGTH immediately before, not the previous calendar unit, so a 31-day month
 * is never measured against a 28-day one.
 */
export function compare(current: number, previous: number): ComparisonView {
  return {
    current,
    previous,
    changePercent:
      previous === 0
        ? null
        : Math.round(safeDivide((current - previous) * 100, previous) * 10) / 10,
  };
}
