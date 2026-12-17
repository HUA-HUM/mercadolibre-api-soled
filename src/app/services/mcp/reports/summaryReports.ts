import type { MeliReadService } from '../MeliReadService';
import type { ReportProgress } from './McpReportsService';
import { adsByCampaign } from './ads';
import { fetchOrders, hasDiscount, round2 } from './orders';
import { type Period, addDays, bucketOf, dayOf, todayAr } from './period';

export interface SalesSummaryReport {
  period: Period;
  group_by: 'day' | 'week' | 'month';
  paid: {
    orders: number;
    amount: number;
    average_ticket: number;
    units: number;
  };
  by_status: Record<string, { orders: number; amount: number }>;
  series: { period: string; orders: number; amount: number }[];
  truncated: boolean;
}

export async function buildSalesSummary(
  meli: MeliReadService,
  params: { period: Period; group_by: 'day' | 'week' | 'month' },
  progress: (p: ReportProgress) => Promise<void>,
): Promise<SalesSummaryReport> {
  const { orders, truncated } = await fetchOrders(meli, params.period, {
    onPage: (done, total) => progress({ step: 'leyendo órdenes', done, total }),
  });
  const byStatus: SalesSummaryReport['by_status'] = {};
  const series = new Map<string, { orders: number; amount: number }>();
  let paidAmount = 0;
  let paidOrders = 0;
  let units = 0;
  for (const order of orders) {
    const status = (byStatus[order.status] ??= { orders: 0, amount: 0 });
    status.orders += 1;
    status.amount = round2(status.amount + order.total_amount);
    if (order.status !== 'paid') continue;
    paidOrders += 1;
    paidAmount += order.total_amount;
    units += order.order_items.reduce((sum, line) => sum + line.quantity, 0);
    const bucket = bucketOf(dayOf(order.date_created), params.group_by);
    const entry = series.get(bucket) ?? { orders: 0, amount: 0 };
    entry.orders += 1;
    entry.amount = round2(entry.amount + order.total_amount);
    series.set(bucket, entry);
  }
  return {
    period: params.period,
    group_by: params.group_by,
    paid: {
      orders: paidOrders,
      amount: round2(paidAmount),
      average_ticket: paidOrders ? round2(paidAmount / paidOrders) : 0,
      units,
    },
    by_status: byStatus,
    series: [...series.entries()]
      .map(([period, value]) => ({ period, ...value }))
      .sort((a, b) => a.period.localeCompare(b.period)),
    truncated,
  };
}

/** Computed on demand: the "last snapshot" of the original design had a warehouse behind it. */
export async function buildPerformanceSummary(
  meli: MeliReadService,
  progress: (p: ReportProgress) => Promise<void>,
) {
  const today = todayAr();
  const period = { from: addDays(today, -29), to: today };
  const { orders, truncated } = await fetchOrders(meli, period, {
    status: 'paid',
    onPage: (done, total) => progress({ step: 'leyendo ventas', done, total }),
  });
  const amount = orders.reduce((sum, o) => sum + o.total_amount, 0);
  const discounted = orders.filter(hasDiscount);
  const soldItems = new Set(
    orders.flatMap((o) => o.order_items.map((line) => line.item.id)),
  );
  const active = await meli.get<{ paging: { total: number } }>(
    `/users/${meli.sellerId}/items/search`,
    {
      status: 'active',
      limit: 1,
    },
  );
  let ads: Awaited<ReturnType<typeof adsByCampaign>>['summary'] | null = null;
  let adsWarning: string | undefined;
  try {
    ads = (await adsByCampaign(meli, period)).summary;
  } catch {
    adsWarning =
      'No se pudieron leer las métricas de Product Ads: el resumen sale sin publicidad.';
  }
  return {
    period,
    sales: {
      paid_orders: orders.length,
      amount: round2(amount),
      average_ticket: orders.length ? round2(amount / orders.length) : 0,
      truncated,
    },
    promotions: {
      discounted_orders: discounted.length,
      discounted_share_pct: orders.length
        ? round2((discounted.length / orders.length) * 100)
        : 0,
    },
    listings: {
      active: active.paging.total,
      with_sales: soldItems.size,
      with_sales_share_pct: active.paging.total
        ? round2((soldItems.size / active.paging.total) * 100)
        : 0,
    },
    ads: ads && {
      cost: ads.cost,
      acos: ads.acos,
      attributed_amount: ads.total_amount,
      prints: ads.prints,
      clicks: ads.clicks,
      ads_share_of_sales_pct: amount
        ? round2(((ads.total_amount ?? 0) / amount) * 100)
        : 0,
    },
    warning: adsWarning,
  };
}
