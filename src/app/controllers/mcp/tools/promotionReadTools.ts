import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MeliReadService } from 'src/app/services/mcp/MeliReadService';
import {
  MAX_ROWS,
  READ_ONLY,
  ToolInputError,
  normalizeItemId,
  runTool,
} from './toolKit';

type Promotion = { id: string; type: string; status: string; name?: string };

export function registerPromotionReadTools(
  server: McpServer,
  meli: MeliReadService,
): void {
  const listPromotions = () =>
    meli.get<{ results: Promotion[]; paging: { total: number } }>(
      `/seller-promotions/users/${meli.sellerId}`,
      { app_version: 'v2' },
    );

  server.registerTool(
    'list_promotions',
    {
      title: 'Listar promociones',
      description:
        'Promociones y campañas de la cuenta: DEAL, PRICE_DISCOUNT, SELLER_CAMPAIGN, SMART, LIGHTNING, DOD, SELLER_COUPON_CAMPAIGN, etc., con estado y fechas.',
      inputSchema: {
        type: z
          .string()
          .max(40)
          .optional()
          .describe('Filtra por tipo, ej. DEAL.'),
      },
      annotations: READ_ONLY,
    },
    ({ type }) =>
      runTool('list_promotions', async () => {
        const { results } = await listPromotions();
        const promotions = type
          ? results.filter((p) => p.type === type)
          : results;
        return { total: promotions.length, promotions };
      }),
  );

  server.registerTool(
    'list_promotion_items',
    {
      title: 'Listar ítems de una promoción',
      description:
        'Publicaciones de una promoción con su estado (candidate, pending, started), precio y precios sugeridos. Paginá con search_after (viene en la respuesta). Filtros: status (de la promoción para el ítem) y status_item (de la publicación).',
      inputSchema: {
        promotion_id: z.string().max(40),
        promotion_type: z
          .string()
          .max(40)
          .optional()
          .describe('Si no viene, se toma de list_promotions.'),
        status: z.string().max(20).optional(),
        status_item: z.string().max(20).optional(),
        search_after: z.string().max(400).optional(),
        limit: z.number().int().min(1).max(MAX_ROWS).optional(),
      },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool('list_promotion_items', async () => {
        let type = args.promotion_type;
        if (!type) {
          const { results } = await listPromotions();
          type = results.find((p) => p.id === args.promotion_id)?.type;
          if (!type) {
            throw new ToolInputError(
              `No encontré la promoción ${args.promotion_id}: pasá promotion_type.`,
            );
          }
        }
        const data = await meli.get<{
          results: Record<string, unknown>[];
          paging: { total: number; searchAfter?: string };
        }>(
          `/seller-promotions/promotions/${encodeURIComponent(args.promotion_id)}/items`,
          {
            promotion_type: type,
            app_version: 'v2',
            status: args.status,
            status_item: args.status_item,
            search_after: args.search_after,
            limit: args.limit ?? 20,
          },
        );
        return {
          promotion_id: args.promotion_id,
          promotion_type: type,
          total: data.paging.total,
          items: data.results,
          search_after: data.results.length
            ? (data.paging.searchAfter ?? null)
            : null,
        };
      }),
  );

  server.registerTool(
    'get_item_promotions',
    {
      title: 'Consultar promociones por ítem',
      description:
        'Promociones en las que participa o puede participar una publicación, con precio actual y los precios con descuento mínimo, máximo y sugerido de cada una.',
      inputSchema: { item_id: z.string().max(30) },
      annotations: READ_ONLY,
    },
    ({ item_id }) =>
      runTool('get_item_promotions', async () => {
        const id = normalizeItemId(item_id);
        await meli.fetchItems([id], ['id']).then(({ missing }) => {
          if (missing.length)
            throw new ToolInputError(`${id} no existe o no es de la cuenta.`);
        });
        const promotions = await meli.get<Record<string, unknown>[]>(
          `/seller-promotions/items/${id}`,
          { app_version: 'v2' },
        );
        return { item_id: id, promotions };
      }),
  );

  server.registerTool(
    'get_quantity_prices',
    {
      title: 'Consultar precios por cantidad',
      description:
        'Precios vigentes de una publicación, incluidos los escalones por cantidad (PxQ), la version (hace falta para cambiarlos) y si la cuenta tiene el tag business (B2B).',
      inputSchema: { item_id: z.string().max(30) },
      annotations: READ_ONLY,
    },
    ({ item_id }) =>
      runTool('get_quantity_prices', async () => {
        const id = normalizeItemId(item_id);
        const [prices, user] = await Promise.all([
          meli.get<{ prices: Record<string, unknown>[]; version: number }>(
            `/items/${id}/prices`,
            { display_version: 'true' },
            { 'show-all-prices': 'true' },
          ),
          meli.get<{ tags?: string[] }>(`/users/${meli.sellerId}`),
        ]);
        return {
          item_id: id,
          version: prices.version,
          business_seller: (user.tags ?? []).includes('business'),
          prices: prices.prices,
        };
      }),
  );
}
