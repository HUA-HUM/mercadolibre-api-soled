import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { IMcpStore } from 'src/app/services/mcp/McpStore';
import type { MeliReadService } from 'src/app/services/mcp/MeliReadService';
import {
  McpReportsService,
  type ReportAnswer,
} from 'src/app/services/mcp/reports/McpReportsService';
import {
  adsByCampaign,
  adsDaily,
  adsForItem,
} from 'src/app/services/mcp/reports/ads';
import {
  billingPeriods,
  type ChargesReport,
} from 'src/app/services/mcp/reports/charges';
import { fetchOrders, round2 } from 'src/app/services/mcp/reports/orders';
import { resolvePeriod, todayAr } from 'src/app/services/mcp/reports/period';
import type {
  BreakdownReport,
  StaleListingsReport,
} from 'src/app/services/mcp/reports/salesReports';
import {
  type CostRowInput,
  SKU_COSTS_HASH,
  type SkuCost,
  csvToRows,
  parseCosts,
} from 'src/app/services/mcp/skuCosts';
import { MeliApiException } from 'src/core/drivers/repositories/mercadolibre/http/error/MeliApiException';
import { ROW_ATTRIBUTES, itemRow, skuOf } from './itemFields';
import {
  MAX_ROWS,
  READ_ONLY,
  ToolInputError,
  type ToolContext,
  WRITE,
  canWrite,
  normalizeItemId,
  runTool,
} from './toolKit';

export interface SalesToolDeps {
  meli: MeliReadService;
  reports: McpReportsService;
  store: IMcpStore;
}

const MAX_DAYS = 93;
const COST_PREVIEW_SECONDS = 60 * 60;
const dateArg = z
  .string()
  .max(10)
  .optional()
  .describe('AAAA-MM-DD, hora de Argentina, inclusive.');

/** A report still running is a normal answer, not an error. */
function reportOr<T, R>(answer: ReportAnswer<T>, shape: (result: T) => R) {
  return answer.status === 'listo'
    ? {
        status: answer.status,
        calculated_at: answer.calculated_at,
        ...shape(answer.result),
      }
    : answer;
}

export function registerSalesTools(
  server: McpServer,
  deps: SalesToolDeps,
  context: ToolContext,
): void {
  const { meli, reports, store } = deps;

  server.registerTool(
    'get_sales_summary',
    {
      title: 'Resumen de ventas',
      description: `Ventas de un período: total vendido en órdenes pagas, cantidad, ticket promedio, unidades, desglose por estado y la serie. Lee Mercado Libre en vivo; un período largo puede volver "calculando" y hay que repetir la llamada. Por defecto, últimos 7 días agrupado por día. Hasta ${MAX_DAYS} días. Ejemplos: "cuánto vendí esta semana", "ventas de septiembre".`,
      inputSchema: {
        from: dateArg,
        to: dateArg,
        group_by: z.enum(['day', 'week', 'month']).optional(),
      },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool('get_sales_summary', async () => {
        const period = resolvePeriod(args.from, args.to, 7, MAX_DAYS);
        return reports.run(
          'sales_summary',
          { period, group_by: args.group_by ?? 'day' },
          10 * 60,
        );
      }),
  );

  server.registerTool(
    'get_sales_breakdown',
    {
      title: 'Ventas por producto, provincia, logística o promoción',
      description: `Agrupa las ventas pagas del período por dimension: product (publicación, título y SKU), province (provincia de destino), logistic_type (Full, Flex, Colecta…) o promo_status (con_descuento / sin_descuento). item_id opcional filtra a esa publicación. Devuelve unidades, monto, órdenes y share_pct. province y logistic_type leen un envío por orden: pueden volver "calculando". Por defecto, últimos 30 días; hasta ${MAX_DAYS}.`,
      inputSchema: {
        dimension: z.enum([
          'product',
          'province',
          'logistic_type',
          'promo_status',
        ]),
        from: dateArg,
        to: dateArg,
        item_id: z.string().max(30).optional(),
        limit: z.number().int().min(1).max(MAX_ROWS).optional(),
      },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool('get_sales_breakdown', async () => {
        const period = resolvePeriod(args.from, args.to, 30, MAX_DAYS);
        const itemId = args.item_id ? normalizeItemId(args.item_id) : undefined;
        const answer = await reports.run<BreakdownReport>(
          'sales_breakdown',
          { period, dimension: args.dimension, item_id: itemId },
          30 * 60,
        );
        return reportOr(answer, (r) => ({
          ...r,
          rows: r.rows.slice(0, args.limit ?? 20),
          rows_total: r.rows.length,
        }));
      }),
  );

  server.registerTool(
    'get_order_detail',
    {
      title: 'Detalle de una orden',
      description:
        'Una orden: estado, comprador (apodo), totales, pagos, envío (estado, logística, provincia), ítems y descuentos. Ejemplo: "qué pasó con la orden 2000018641611928".',
      inputSchema: { order_id: z.union([z.string().max(25), z.number()]) },
      annotations: READ_ONLY,
    },
    ({ order_id }) =>
      runTool('get_order_detail', async () => {
        const id = String(order_id).trim();
        if (!/^\d+$/.test(id))
          throw new ToolInputError('El número de orden son solo dígitos.');
        const order = await meli.get<
          Record<string, unknown> & {
            seller: { id: number };
            buyer?: { nickname?: string };
            shipping?: { id?: number };
            payments?: {
              id: number;
              status: string;
              payment_type?: string;
              total_paid_amount?: number;
              installments?: number;
            }[];
            order_items: {
              item: { id: string; title: string; seller_sku?: string };
              quantity: number;
              unit_price: number;
              full_unit_price?: number;
              sale_fee?: number;
            }[];
          }
        >(`/orders/${id}`);
        if (String(order.seller.id) !== meli.sellerId)
          throw new ToolInputError('Esa orden no es de la cuenta.');
        const [shipment, discounts] = await Promise.all([
          order.shipping?.id
            ? meli
                .get<{
                  status?: string;
                  substatus?: string;
                  logistic?: { type?: string };
                  destination?: {
                    shipping_address?: { state?: { name?: string } };
                  };
                }>(
                  `/shipments/${order.shipping.id}`,
                  {},
                  { 'x-format-new': 'true' },
                )
                .catch(() => null)
            : null,
          meli
            .get<unknown>(`/orders/${id}/discounts`)
            .catch((error: unknown) => {
              // ML answers 404 when the order had no discounts.
              if (
                error instanceof MeliApiException &&
                error.getStatus() === 404
              )
                return null;
              throw error;
            }),
        ]);
        return {
          order_id: order.id,
          pack_id: order.pack_id,
          status: order.status,
          date_created: order.date_created,
          buyer: order.buyer?.nickname,
          total_amount: order.total_amount,
          paid_amount: order.paid_amount,
          tags: order.tags,
          items: order.order_items.map((line) => ({
            item_id: line.item.id,
            title: line.item.title,
            sku: line.item.seller_sku,
            quantity: line.quantity,
            unit_price: line.unit_price,
            full_unit_price: line.full_unit_price,
            sale_fee: line.sale_fee,
          })),
          payments: (order.payments ?? []).map((p) => ({
            id: p.id,
            status: p.status,
            type: p.payment_type,
            total_paid: p.total_paid_amount,
            installments: p.installments,
          })),
          shipping: shipment && {
            shipment_id: order.shipping?.id,
            status: shipment.status,
            substatus: shipment.substatus,
            logistic_type: shipment.logistic?.type,
            province: shipment.destination?.shipping_address?.state?.name,
          },
          discounts,
        };
      }),
  );

  server.registerTool(
    'get_ads_metrics',
    {
      title: 'Métricas de Product Ads',
      description:
        'Product Ads (no incluye Display Ads) del período: gasto, ACOS, clicks, impresiones, monto atribuido y unidades, en total y por campaña. daily=true agrega la serie por día. Por defecto, últimos 30 días; hasta 90.',
      inputSchema: {
        from: dateArg,
        to: dateArg,
        daily: z.boolean().optional(),
      },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool('get_ads_metrics', async () => {
        const period = resolvePeriod(args.from, args.to, 30, 90);
        const [byCampaign, daily] = await Promise.all([
          adsByCampaign(meli, period),
          args.daily ? adsDaily(meli, period) : null,
        ]);
        return { period, ...byCampaign, daily: daily ?? undefined };
      }),
  );

  server.registerTool(
    'get_ml_charges',
    {
      title: 'Cargos y percepciones',
      description:
        'Lo que Mercado Libre le cobró a la cuenta en un período de facturación: neto, cargos, bonificaciones y desglose por categoría (comisiones, cuotas, envíos, Full, devoluciones, publicidad) y por tipo. Las percepciones (IIBB por provincia, percepciones de IVA) van aparte y no entran al neto. ml_period_amount es lo que factura Mercado Libre en el período, percepciones incluidas, comparable con total_read; si ML no devolvió todos los movimientos viene un warning con la diferencia. Con order_id trae el detalle de esa orden. Por defecto, el período abierto. ML deja leer la facturación de a 100 movimientos y 5 veces por minuto: un mes de unos 2500 movimientos tarda unos 5 minutos. La primera vez vuelve "calculando"; después queda guardado.',
      inputSchema: {
        period_key: z
          .string()
          .max(10)
          .optional()
          .describe('Ej. 2026-11-01. Sin valor: el último período.'),
        order_id: z.union([z.string().max(25), z.number()]).optional(),
      },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool('get_ml_charges', async () => {
        const periods = await billingPeriods(meli);
        const key = args.period_key ?? periods[0]?.key;
        const period = periods.find((p) => p.key === key);
        if (!key || !period) {
          throw new ToolInputError(
            `Período desconocido. Disponibles: ${periods.map((p) => p.key).join(', ')}`,
          );
        }
        const answer = await reports.run<ChargesReport>(
          'charges',
          { period_key: key },
          period.period_status === 'OPEN' ? 2 * 60 * 60 : 7 * 24 * 60 * 60,
        );
        const orderId =
          args.order_id === undefined ? null : Number(args.order_id);
        return reportOr(answer, ({ rows, ...report }) => ({
          ...report,
          order_detail:
            orderId === null
              ? undefined
              : rows.filter((row) => row.order_id === orderId),
          available_periods: periods.map(
            (p) => `${p.key} (${p.period_status})`,
          ),
        }));
      }),
  );

  server.registerTool(
    'get_item_sales_and_ads',
    {
      title: 'Ventas y Product Ads por publicación',
      description:
        'Una publicación: datos básicos, unidades y monto vendidos en órdenes pagas del período y sus métricas de Product Ads. Por defecto, últimos 30 días; hasta 93. Ejemplos: "cómo viene MLA1153299813", "cuánto gasté en ads de este ítem".',
      inputSchema: { item_id: z.string().max(30), from: dateArg, to: dateArg },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool('get_item_sales_and_ads', async () => {
        const id = normalizeItemId(args.item_id);
        const period = resolvePeriod(args.from, args.to, 30, MAX_DAYS);
        const { items, missing } = await meli.fetchItems([id], ROW_ATTRIBUTES);
        if (missing.length)
          throw new ToolInputError(`${id} no existe o no es de la cuenta.`);
        const [{ orders, truncated }, ads] = await Promise.all([
          fetchOrders(meli, period, { status: 'paid', item: id }),
          adsForItem(meli, id, period).catch(() => null),
        ]);
        const lines = orders.flatMap((o) =>
          o.order_items.filter((line) => line.item.id === id),
        );
        return {
          item: itemRow(items[0]),
          period,
          sales: {
            orders: orders.length,
            units: lines.reduce((sum, line) => sum + line.quantity, 0),
            amount: round2(
              lines.reduce(
                (sum, line) => sum + line.quantity * line.unit_price,
                0,
              ),
            ),
            truncated,
          },
          ads: ads ?? 'No se pudieron leer las métricas de Product Ads.',
        };
      }),
  );

  server.registerTool(
    'get_performance_summary',
    {
      title: 'Resumen de rendimiento',
      description:
        'Foto de los últimos 30 días: ventas pagas, ticket promedio, % de ventas con descuento, publicaciones activas y cuántas vendieron, y Product Ads (gasto, ACOS, impresiones). Se calcula en el momento y queda guardado unas horas; si la publicidad no responde sale sin esa parte, con un aviso.',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    () =>
      runTool('get_performance_summary', () =>
        reports.run('performance', { day: todayAr() }, 3 * 60 * 60),
      ),
  );

  server.registerTool(
    'get_stale_listings',
    {
      title: 'Publicaciones con stock sin ventas',
      description: `Publicaciones activas con stock que no tuvieron ninguna venta paga en los últimos N días (30 por defecto). Recorre todas las activas: la primera vez vuelve "calculando". Página de hasta ${MAX_ROWS}; seguí con offset=next_offset.`,
      inputSchema: {
        days: z.number().int().min(7).max(90).optional(),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(MAX_ROWS).optional(),
      },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool('get_stale_listings', async () => {
        const answer = await reports.run<StaleListingsReport>(
          'stale_listings',
          { days: args.days ?? 30, day: todayAr() },
          3 * 60 * 60,
        );
        if (answer.status !== 'listo') return answer;
        const { stale_ids: ids, ...report } = answer.result;
        const offset = args.offset ?? 0;
        const limit = args.limit ?? 20;
        const { items } = await meli.fetchItems(
          ids.slice(offset, offset + limit),
          ROW_ATTRIBUTES,
        );
        return {
          status: 'listo',
          calculated_at: answer.calculated_at,
          ...report,
          stale_total: ids.length,
          items: items
            .map(itemRow)
            .filter((row) => (row.available_quantity as number) > 0),
          next_offset: offset + limit < ids.length ? offset + limit : null,
        };
      }),
  );

  server.registerTool(
    'get_sku_margins',
    {
      title: 'Margen por SKU',
      description: `Precio de la publicación menos el costo unitario cargado para su SKU (con preview_sku_costs / confirm_sku_costs). Sin costo, margin es null. Con sku mira solo ese; si no, recorre las publicaciones activas de a ${MAX_ROWS} (offset=next_offset).`,
      inputSchema: {
        sku: z.string().max(100).optional(),
        offset: z.number().int().min(0).max(1000).optional(),
        limit: z.number().int().min(1).max(MAX_ROWS).optional(),
      },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool('get_sku_margins', async () => {
        const offset = args.offset ?? 0;
        const limit = args.limit ?? 20;
        const page = await meli.get<{
          results: string[];
          paging: { total: number };
        }>(
          `/users/${meli.sellerId}/items/search`,
          args.sku
            ? { seller_sku: args.sku, limit: MAX_ROWS }
            : { status: 'active', offset, limit },
        );
        const { items } = await meli.fetchItems(page.results, ROW_ATTRIBUTES);
        const skus = items.map((item) => skuOf(item) ?? '');
        const costs = await store.hget<SkuCost>(
          SKU_COSTS_HASH,
          skus.filter(Boolean),
        );
        const costOf = new Map(
          skus.filter(Boolean).map((sku, index) => [sku, costs[index]]),
        );
        const next = offset + limit;
        return {
          costs_loaded: await store.hlen(SKU_COSTS_HASH),
          items: items.map((item, index) => {
            const cost = costOf.get(skus[index]) ?? null;
            const price = item.price as number;
            const comparable = cost && cost.currency_id === 'ARS';
            return {
              ...itemRow(item),
              unit_cost: cost?.unit_cost ?? null,
              cost_currency: cost?.currency_id ?? null,
              margin: comparable ? round2(price - cost.unit_cost) : null,
              margin_pct:
                comparable && price
                  ? round2(((price - cost.unit_cost) / price) * 100)
                  : null,
              note:
                cost && !comparable
                  ? 'El costo está en USD: no se compara con el precio en ARS.'
                  : undefined,
            };
          }),
          next_offset:
            !args.sku && next < page.paging.total && next <= 1000 ? next : null,
        };
      }),
  );

  if (!canWrite(context)) return;

  server.registerTool(
    'preview_sku_costs',
    {
      title: 'Preparar carga de costos',
      description: `[WRITE] Arma el preview de costos unitarios por SKU, desde un CSV (columnas sku, unit_cost y currency_id opcional, separado por coma o punto y coma) o desde rows. No guarda nada. Moneda por defecto ARS (también USD). Hasta 2000 filas. Después: confirm_sku_costs con el preview_id, antes de ${COST_PREVIEW_SECONDS / 60} minutos.`,
      inputSchema: {
        csv: z.string().max(200_000).optional(),
        rows: z
          .array(
            z.object({
              sku: z.string().max(100),
              unit_cost: z.union([z.number(), z.string().max(30)]),
              currency_id: z.string().max(5).optional(),
            }),
          )
          .max(2000)
          .optional(),
      },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool('preview_sku_costs', async () => {
        if (!args.csv === !args.rows)
          throw new ToolInputError('Mandá csv o rows (uno de los dos).');
        const parsed = parseCosts(
          args.csv ? csvToRows(args.csv) : (args.rows as CostRowInput[]),
        );
        if (parsed.rows.length === 0) {
          return {
            preview_id: null,
            errors: parsed.errors,
            hint: 'No quedó ninguna fila válida.',
          };
        }
        const current = await store.hget<SkuCost>(
          SKU_COSTS_HASH,
          parsed.rows.map((row) => row.sku),
        );
        const rows = parsed.rows.map((row, index) => {
          const before = current[index];
          const change = !before
            ? 'nuevo'
            : before.unit_cost === row.unit_cost &&
                before.currency_id === row.currency_id
              ? 'igual'
              : 'cambia';
          return {
            ...row,
            before: before ? `${before.unit_cost} ${before.currency_id}` : null,
            change,
          };
        });
        const previewId = randomUUID();
        await store.set(
          `cost-preview:${previewId}`,
          parsed.rows,
          COST_PREVIEW_SECONDS,
        );
        const count = (change: string) =>
          rows.filter((row) => row.change === change).length;
        return {
          preview_id: previewId,
          valid_rows: rows.length,
          new: count('nuevo'),
          changed: count('cambia'),
          unchanged: count('igual'),
          errors: parsed.errors,
          duplicates_last_wins: parsed.duplicates,
          sample: rows.slice(0, MAX_ROWS),
        };
      }),
  );

  server.registerTool(
    'confirm_sku_costs',
    {
      title: 'Guardar costos',
      description:
        '[WRITE] Guarda EXACTAMENTE el preview de costos: reescribe el costo de cada SKU. Obligatorio confirm=true y el preview_id. Un preview se puede confirmar una sola vez.',
      inputSchema: { preview_id: z.string().uuid(), confirm: z.literal(true) },
      annotations: { ...WRITE, destructiveHint: false, openWorldHint: false },
    },
    ({ preview_id }) =>
      runTool('confirm_sku_costs', async () => {
        const rows = await store.take<
          { sku: string; unit_cost: number; currency_id: string }[]
        >(`cost-preview:${preview_id}`);
        if (!rows)
          throw new ToolInputError(
            'Ese preview venció o ya se usó: armá uno nuevo con preview_sku_costs.',
          );
        const updatedAt = new Date().toISOString();
        await store.hset(
          SKU_COSTS_HASH,
          Object.fromEntries(
            rows.map((row) => [
              row.sku,
              {
                unit_cost: row.unit_cost,
                currency_id: row.currency_id,
                updated_at: updatedAt,
              } satisfies SkuCost,
            ]),
          ),
        );
        return {
          saved: rows.length,
          costs_loaded: await store.hlen(SKU_COSTS_HASH),
        };
      }),
  );
}
