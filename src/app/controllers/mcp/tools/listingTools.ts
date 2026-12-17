import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MeliReadService } from 'src/app/services/mcp/MeliReadService';
import { ROW_ATTRIBUTES, itemRow } from './itemFields';
import {
  MAX_ROWS,
  READ_ONLY,
  ToolInputError,
  normalizeItemId,
  runTool,
} from './toolKit';

const STATUSES = [
  'active',
  'paused',
  'closed',
  'under_review',
  'inactive',
] as const;
// ML's classic paging stops at offset 1000.
const MAX_OFFSET = 1000;

type SearchPage = { results: string[]; paging: { total: number } };

interface PerformanceRule {
  key: string;
  status: string;
  wordings?: { title?: string; label?: string; link?: string };
}
interface PerformanceVariable {
  key: string;
  status: string;
  title?: string;
  rules?: PerformanceRule[];
}
interface PerformanceBucket {
  key: string;
  status: string;
  score?: number;
  variables?: PerformanceVariable[];
}

export function registerListingTools(
  server: McpServer,
  meli: MeliReadService,
): void {
  const search = (query: Record<string, string | number | undefined>) =>
    meli.get<SearchPage>(`/users/${meli.sellerId}/items/search`, query);

  server.registerTool(
    'get_listings_summary',
    {
      title: 'Resumen de publicaciones y stock',
      description: `Cuántas publicaciones hay por estado y una página de ítems (item_id, título, SKU, estado, stock, precio). Hasta ${MAX_ROWS} por página: si next_offset no es null, volvé a llamar con offset=next_offset. low_stock=true deja solo las pausadas por falta de stock. Ejemplos: "qué publicaciones tengo sin stock", "cuántas activas tengo".`,
      inputSchema: {
        status: z
          .enum(STATUSES)
          .optional()
          .describe('Filtra la página; los conteos siempre vienen todos.'),
        low_stock: z.boolean().optional(),
        offset: z.number().int().min(0).max(MAX_OFFSET).optional(),
        limit: z.number().int().min(1).max(MAX_ROWS).optional(),
      },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool('get_listings_summary', async () => {
        const offset = args.offset ?? 0;
        const limit = args.limit ?? 20;
        const totals = await Promise.all(
          STATUSES.map((status) => search({ status, limit: 1 })),
        );
        const outOfStock = await search({
          status: 'paused',
          sub_status: 'out_of_stock',
          limit: 1,
        });
        const page = await search(
          args.low_stock
            ? { status: 'paused', sub_status: 'out_of_stock', offset, limit }
            : { status: args.status, offset, limit },
        );
        const { items } = await meli.fetchItems(page.results, ROW_ATTRIBUTES);
        const next = offset + limit;
        return {
          by_status: Object.fromEntries(
            STATUSES.map((status, index) => [
              status,
              totals[index].paging.total,
            ]),
          ),
          paused_out_of_stock: outOfStock.paging.total,
          page_total: page.paging.total,
          items: items.map(itemRow),
          next_offset:
            next < page.paging.total && next <= MAX_OFFSET ? next : null,
          note:
            page.paging.total > MAX_OFFSET
              ? `Mercado Libre solo deja paginar hasta ${MAX_OFFSET}.`
              : undefined,
        };
      }),
  );

  server.registerTool(
    'get_item_quality',
    {
      title: 'Calidad de una publicación',
      description:
        'Score, nivel y acciones pendientes para mejorar una publicación (GET /item/{id}/performance).',
      inputSchema: { item_id: z.string().max(30) },
      annotations: READ_ONLY,
    },
    ({ item_id }) =>
      runTool('get_item_quality', async () => {
        const id = normalizeItemId(item_id);
        const data = await meli.get<{
          score: number;
          level: string;
          level_wording: string;
          calculated_at: string;
          buckets: PerformanceBucket[];
        }>(`/item/${id}/performance`);
        // A user product repeats the same pending action once per listing.
        const pending = new Map<
          string,
          {
            key: string;
            what?: string;
            applies_to: string[];
            actions: { key: string; label?: string; link?: string }[];
          }
        >();
        for (const bucket of data.buckets) {
          for (const variable of bucket.variables ?? []) {
            if (variable.status !== 'PENDING') continue;
            const entry = pending.get(variable.key) ?? {
              key: variable.key,
              what: variable.title,
              applies_to: [],
              actions: (variable.rules ?? [])
                .filter((rule) => rule.status === 'PENDING')
                .map((rule) => ({
                  key: rule.key,
                  label: rule.wordings?.label,
                  link: rule.wordings?.link,
                })),
            };
            entry.applies_to.push(bucket.key);
            pending.set(variable.key, entry);
          }
        }
        return {
          item_id: id,
          score: data.score,
          level: data.level,
          level_wording: data.level_wording,
          calculated_at: data.calculated_at,
          pending: [...pending.values()],
        };
      }),
  );

  server.registerTool(
    'get_item_visits',
    {
      title: 'Visitas por publicación',
      description:
        'Visitas totales (últimos dos años) y la serie diaria de una publicación. last: días, 30 por defecto, máximo 150.',
      inputSchema: {
        item_id: z.string().max(30),
        last: z.number().int().min(1).max(150).optional(),
      },
      annotations: READ_ONLY,
    },
    ({ item_id, last }) =>
      runTool('get_item_visits', async () => {
        const id = normalizeItemId(item_id);
        const [total, window] = await Promise.all([
          meli.get<Record<string, number>>('/visits/items', { ids: id }),
          meli.get<{
            total_visits: number;
            results: { date: string; total: number }[];
          }>(`/items/${id}/visits/time_window`, {
            last: last ?? 30,
            unit: 'day',
          }),
        ]);
        return {
          item_id: id,
          total_visits: total[id] ?? 0,
          last_days: last ?? 30,
          visits_in_window: window.total_visits,
          daily: window.results
            .map((day) => ({ date: day.date.slice(0, 10), visits: day.total }))
            .sort((a, b) => a.date.localeCompare(b.date)),
        };
      }),
  );
}

export function registerCatalogReadTools(
  server: McpServer,
  meli: MeliReadService,
): void {
  const BATCH = 10;

  server.registerTool(
    'get_price_to_win',
    {
      title: 'Consultar precio ganador',
      description: `Precio para ganar la ficha de catálogo (GET /items/{id}/price_to_win): estado de competencia, precio actual, precio para ganar y el ganador. Sin item_id recorre las publicaciones de catálogo activas de a ${BATCH}; seguí con offset=next_offset.`,
      inputSchema: {
        item_id: z.string().max(30).optional(),
        offset: z.number().int().min(0).max(MAX_OFFSET).optional(),
      },
      annotations: READ_ONLY,
    },
    ({ item_id, offset }) =>
      runTool('get_price_to_win', async () => {
        let ids: string[];
        let total = 1;
        if (item_id) {
          ids = [normalizeItemId(item_id)];
        } else {
          const page = await meli.get<SearchPage>(
            `/users/${meli.sellerId}/items/search`,
            {
              status: 'active',
              catalog_listing: 'true',
              offset: offset ?? 0,
              limit: BATCH,
            },
          );
          ids = page.results;
          total = page.paging.total;
          if (ids.length === 0)
            throw new ToolInputError(
              'No hay publicaciones de catálogo activas en ese rango.',
            );
        }
        const results = await Promise.all(
          ids.map((id) =>
            meli.get<Record<string, unknown>>(`/items/${id}/price_to_win`, {
              siteId: 'MLA',
              version: 'v2',
            }),
          ),
        );
        const next = (offset ?? 0) + BATCH;
        return {
          catalog_listings_total: item_id ? undefined : total,
          items: results.map((result) => ({
            item_id: result.item_id,
            status: result.status,
            current_price: result.current_price,
            price_to_win: result.price_to_win,
            visit_share: result.visit_share,
            reason: result.reason,
            catalog_product_id: result.catalog_product_id,
            winner: result.winner,
            boosts: result.boosts,
          })),
          next_offset:
            !item_id && next < total && next <= MAX_OFFSET ? next : null,
        };
      }),
  );
}
