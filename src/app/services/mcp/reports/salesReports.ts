import type { MeliReadService } from '../MeliReadService';
import type { ReportProgress } from './McpReportsService';
import { type MeliOrder, fetchOrders, hasDiscount, round2 } from './orders';
import { type Period, addDays, todayAr } from './period';

const SHIPMENTS_IN_PARALLEL = 8;
const SCAN_PAGE = 100;

export type SalesDimension =
  | 'product'
  | 'province'
  | 'logistic_type'
  | 'promo_status';

const LOGISTIC_LABELS: Record<string, string> = {
  fulfillment: 'Full',
  self_service: 'Flex',
  cross_docking: 'Colecta',
  xd_drop_off: 'Colecta (drop off)',
  drop_off: 'Despacho en correo',
  default: 'Mercado Envíos',
};

type Group = {
  key: string;
  label?: string;
  units: number;
  amount: number;
  orders: Set<number>;
};

export interface BreakdownRow {
  key: string;
  label?: string;
  units: number;
  amount: number;
  orders: number;
  share_pct: number;
}

export interface BreakdownReport {
  period: Period;
  dimension: SalesDimension;
  item_id?: string;
  paid_orders: number;
  total_amount: number;
  truncated: boolean;
  rows: BreakdownRow[];
  /** Orders whose shipment could not be read (province/logistic only). */
  unknown_shipments?: number;
}

type Shipment = {
  logistic?: { type?: string };
  destination?: { shipping_address?: { state?: { name?: string } } };
};

async function shipmentsOf(
  meli: MeliReadService,
  orders: MeliOrder[],
  progress: (p: ReportProgress) => Promise<void>,
): Promise<Map<number, Shipment | null>> {
  const ids = [
    ...new Set(
      orders
        .map((o) => o.shipping?.id)
        .filter((id): id is number => Boolean(id)),
    ),
  ];
  const found = new Map<number, Shipment | null>();
  for (let index = 0; index < ids.length; index += SHIPMENTS_IN_PARALLEL) {
    const chunk = ids.slice(index, index + SHIPMENTS_IN_PARALLEL);
    const results = await Promise.all(
      chunk.map((id) =>
        meli
          .get<Shipment>(`/shipments/${id}`, {}, { 'x-format-new': 'true' })
          .catch(() => null),
      ),
    );
    chunk.forEach((id, position) => found.set(id, results[position]));
    await progress({
      step: 'leyendo envíos',
      done: found.size,
      total: ids.length,
    });
  }
  return found;
}

export async function buildSalesBreakdown(
  meli: MeliReadService,
  params: { period: Period; dimension: SalesDimension; item_id?: string },
  progress: (p: ReportProgress) => Promise<void>,
): Promise<BreakdownReport> {
  const { orders, truncated } = await fetchOrders(meli, params.period, {
    status: 'paid',
    item: params.item_id,
    onPage: (done, total) => progress({ step: 'leyendo órdenes', done, total }),
  });
  const needsShipments =
    params.dimension === 'province' || params.dimension === 'logistic_type';
  const shipments = needsShipments
    ? await shipmentsOf(meli, orders, progress)
    : new Map<number, Shipment | null>();

  const groups = new Map<string, Group>();
  const add = (
    key: string,
    label: string | undefined,
    units: number,
    amount: number,
    orderId: number,
  ) => {
    const group = groups.get(key) ?? {
      key,
      label,
      units: 0,
      amount: 0,
      orders: new Set<number>(),
    };
    group.units += units;
    group.amount += amount;
    group.orders.add(orderId);
    groups.set(key, group);
  };

  let unknown = 0;
  for (const order of orders) {
    const lines = order.order_items.filter(
      (line) => !params.item_id || line.item.id === params.item_id,
    );
    const units = lines.reduce((sum, line) => sum + line.quantity, 0);
    const amount = lines.reduce(
      (sum, line) => sum + line.quantity * line.unit_price,
      0,
    );
    switch (params.dimension) {
      case 'product':
        for (const line of lines) {
          add(
            line.item.id,
            `${line.item.title}${line.item.seller_sku ? ` · ${line.item.seller_sku}` : ''}`,
            line.quantity,
            line.quantity * line.unit_price,
            order.id,
          );
        }
        break;
      case 'promo_status':
        add(
          hasDiscount(order) ? 'con_descuento' : 'sin_descuento',
          undefined,
          units,
          amount,
          order.id,
        );
        break;
      default: {
        const shipment = order.shipping?.id
          ? shipments.get(order.shipping.id)
          : null;
        if (!shipment) unknown += 1;
        if (params.dimension === 'province') {
          add(
            shipment?.destination?.shipping_address?.state?.name ?? 'sin_dato',
            undefined,
            units,
            amount,
            order.id,
          );
        } else {
          const type = shipment?.logistic?.type ?? 'sin_dato';
          add(type, LOGISTIC_LABELS[type], units, amount, order.id);
        }
      }
    }
  }

  const totalAmount = [...groups.values()].reduce(
    (sum, g) => sum + g.amount,
    0,
  );
  return {
    period: params.period,
    dimension: params.dimension,
    item_id: params.item_id,
    paid_orders: orders.length,
    total_amount: round2(totalAmount),
    truncated,
    unknown_shipments: needsShipments ? unknown : undefined,
    rows: [...groups.values()]
      .map((g) => ({
        key: g.key,
        label: g.label,
        units: g.units,
        amount: round2(g.amount),
        orders: g.orders.size,
        share_pct: totalAmount ? round2((g.amount / totalAmount) * 100) : 0,
      }))
      .sort((a, b) => b.amount - a.amount),
  };
}

export interface StaleListingsReport {
  days: number;
  since: string;
  active_listings: number;
  sold_listings: number;
  /** Active listing ids without a paid sale since `since`, newest-first order of ML's scan. */
  stale_ids: string[];
  truncated_orders: boolean;
}

/** Every active listing id, through ML's scan (classic paging stops at 1000). */
async function allActiveIds(
  meli: MeliReadService,
  progress: (p: ReportProgress) => Promise<void>,
): Promise<string[]> {
  const ids: string[] = [];
  let scrollId: string | undefined;
  for (;;) {
    const page = await meli.get<{
      results: string[];
      scroll_id?: string;
      paging: { total: number };
    }>(`/users/${meli.sellerId}/items/search`, {
      status: 'active',
      search_type: 'scan',
      limit: SCAN_PAGE,
      scroll_id: scrollId,
    });
    ids.push(...page.results);
    await progress({
      step: 'leyendo publicaciones activas',
      done: ids.length,
      total: page.paging.total,
    });
    if (
      page.results.length === 0 ||
      !page.scroll_id ||
      ids.length >= page.paging.total
    )
      break;
    scrollId = page.scroll_id;
  }
  return [...new Set(ids)];
}

export async function buildStaleListings(
  meli: MeliReadService,
  days: number,
  progress: (p: ReportProgress) => Promise<void>,
): Promise<StaleListingsReport> {
  const today = todayAr();
  const period = { from: addDays(today, -(days - 1)), to: today };
  const active = await allActiveIds(meli, progress);
  const { orders, truncated } = await fetchOrders(meli, period, {
    status: 'paid',
    onPage: (done, total) => progress({ step: 'leyendo ventas', done, total }),
  });
  const sold = new Set(
    orders.flatMap((o) => o.order_items.map((line) => line.item.id)),
  );
  return {
    days,
    since: period.from,
    active_listings: active.length,
    sold_listings: active.filter((id) => sold.has(id)).length,
    stale_ids: active.filter((id) => !sold.has(id)),
    truncated_orders: truncated,
  };
}
