import type { MeliReadService } from '../MeliReadService';
import { type Period, orderDateRange } from './period';

const PAGE = 50;
/** Beyond this the period is too big to read live. */
export const MAX_ORDERS = 5000;

export interface MeliOrderItem {
  item: { id: string; title: string; seller_sku?: string | null };
  quantity: number;
  unit_price: number;
  full_unit_price?: number | null;
  sale_fee?: number | null;
}

export interface MeliOrder {
  id: number;
  status: string;
  date_created: string;
  total_amount: number;
  paid_amount?: number;
  pack_id?: number | null;
  shipping?: { id?: number | null } | null;
  tags?: string[];
  order_items: MeliOrderItem[];
}

export interface FetchedOrders {
  orders: MeliOrder[];
  total: number;
  /** True when the period had more than MAX_ORDERS orders. */
  truncated: boolean;
}

/** Every order of the period (paid only, or all statuses), newest first. */
export async function fetchOrders(
  meli: MeliReadService,
  period: Period,
  options: {
    status?: string;
    item?: string;
    onPage?: (done: number, total: number) => Promise<void>;
  } = {},
): Promise<FetchedOrders> {
  const orders: MeliOrder[] = [];
  let total = 0;
  for (let offset = 0; offset < MAX_ORDERS; offset += PAGE) {
    const page = await meli.get<{
      results: MeliOrder[];
      paging: { total: number };
    }>('/orders/search', {
      seller: meli.sellerId,
      'order.status': options.status,
      item: options.item,
      ...orderDateRange(period),
      sort: 'date_desc',
      offset,
      limit: PAGE,
    });
    total = page.paging.total;
    orders.push(...page.results);
    await options.onPage?.(orders.length, total);
    if (page.results.length < PAGE || orders.length >= total) break;
  }
  return { orders, total, truncated: total > orders.length };
}

/** A sale counts as discounted when ML tagged it or an item sold below its full price. */
export function hasDiscount(order: MeliOrder): boolean {
  return (
    (order.tags ?? []).includes('order_has_discount') ||
    order.order_items.some(
      (line) =>
        line.full_unit_price != null && line.full_unit_price > line.unit_price,
    )
  );
}

export const round2 = (value: number) => Math.round(value * 100) / 100;
