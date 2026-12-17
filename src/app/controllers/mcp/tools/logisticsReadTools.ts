import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type {
  MeliItem,
  MeliReadService,
} from 'src/app/services/mcp/MeliReadService';
import { READ_ONLY, requireIds, runTool } from './toolKit';

const MAX_ITEMS = 50;
const MAX_FLEX_ITEMS = 20;

type Location = { type: string; quantity: number; availability_type?: string };

interface FullStockRow {
  item_id: string;
  user_product_id: string | null;
  variation_id?: number;
  logistic_type: string | null;
  published_quantity: number | null;
  full_quantity: number | null;
  own_warehouse_quantity: number | null;
  full_without_stock: boolean;
  note?: string;
}

/** Real stock lives per user product (per variation if the item has them). */
async function fullStockOf(
  meli: MeliReadService,
  item: MeliItem,
): Promise<FullStockRow[]> {
  const logistic =
    ((item.shipping ?? {}) as { logistic_type?: string }).logistic_type ?? null;
  const variations = (item.variations ?? []) as {
    id: number;
    user_product_id?: string;
    available_quantity?: number;
  }[];
  const targets: {
    upid: string | null;
    variation: number | undefined;
    published: number | null;
  }[] = variations.length
    ? variations.map((v) => ({
        upid: v.user_product_id ?? null,
        variation: v.id,
        published: v.available_quantity ?? null,
      }))
    : [
        {
          upid: (item.user_product_id as string | undefined) ?? null,
          variation: undefined,
          published: (item.available_quantity as number) ?? null,
        },
      ];

  return Promise.all(
    targets.map(async (target) => {
      const base = {
        item_id: item.id,
        user_product_id: target.upid,
        variation_id: target.variation,
        logistic_type: logistic,
        published_quantity: target.published,
      };
      if (!target.upid) {
        return {
          ...base,
          full_quantity: null,
          own_warehouse_quantity: null,
          full_without_stock: false,
          note: 'La publicación no tiene user_product_id: solo se conoce el stock publicado.',
        };
      }
      const stock = await meli.get<{ locations: Location[] }>(
        `/user-products/${target.upid}/stock`,
      );
      const at = (type: string) => stock.locations.find((l) => l.type === type);
      const full = at('meli_facility');
      return {
        ...base,
        full_quantity: full?.quantity ?? null,
        own_warehouse_quantity: at('selling_address')?.quantity ?? null,
        full_without_stock:
          logistic === 'fulfillment' && (full?.quantity ?? 0) === 0,
      };
    }),
  );
}

export function registerLogisticsReadTools(
  server: McpServer,
  meli: MeliReadService,
): void {
  const itemsFor = (ids: string[]) =>
    meli.fetchItems(ids, [
      'id',
      'title',
      'available_quantity',
      'shipping',
      'user_product_id',
      'variations',
      'category_id',
    ]);

  server.registerTool(
    'get_full_stock',
    {
      title: 'Consultar stock real de Full',
      description: `Stock real por ubicación (GET /user-products/{id}/stock): en Full (meli_facility) y en el depósito propio (selling_address). Marca full_without_stock. Con variaciones, una fila por variación. Hasta ${MAX_ITEMS} MLA.`,
      inputSchema: {
        item_ids: z.array(z.string().max(30)).min(1).max(MAX_ITEMS),
      },
      annotations: READ_ONLY,
    },
    ({ item_ids }) =>
      runTool('get_full_stock', async () => {
        const { items, missing } = await itemsFor(
          requireIds(item_ids, MAX_ITEMS),
        );
        const rows = (
          await Promise.all(items.map((item) => fullStockOf(meli, item)))
        ).flat();
        return { rows, missing };
      }),
  );

  server.registerTool(
    'compare_full_stock',
    {
      title: 'Comparar stock publicado con inventario Full',
      description: `Compara el stock publicado (available_quantity) con el stock real en Full y marca las diferencias. Hasta ${MAX_ITEMS} MLA.`,
      inputSchema: {
        item_ids: z.array(z.string().max(30)).min(1).max(MAX_ITEMS),
      },
      annotations: READ_ONLY,
    },
    ({ item_ids }) =>
      runTool('compare_full_stock', async () => {
        const { items, missing } = await itemsFor(
          requireIds(item_ids, MAX_ITEMS),
        );
        const rows = (
          await Promise.all(items.map((item) => fullStockOf(meli, item)))
        ).flat();
        const compared = rows.map((row) => ({
          ...row,
          differs:
            row.logistic_type === 'fulfillment' &&
            row.full_quantity !== null &&
            row.published_quantity !== row.full_quantity,
        }));
        return {
          differences: compared.filter((row) => row.differs).length,
          rows: compared,
          missing,
        };
      }),
  );

  server.registerTool(
    'get_flex_status',
    {
      title: 'Consultar Flex y elegibilidad',
      description: `Si cada publicación tiene Flex activo (has_flex), los tags self_service_in/out del envío y si su categoría admite Mercado Envíos. Hasta ${MAX_FLEX_ITEMS} MLA.`,
      inputSchema: {
        item_ids: z.array(z.string().max(30)).min(1).max(MAX_FLEX_ITEMS),
      },
      annotations: READ_ONLY,
    },
    ({ item_ids }) =>
      runTool('get_flex_status', async () => {
        const { items, missing } = await itemsFor(
          requireIds(item_ids, MAX_FLEX_ITEMS),
        );
        const categories = new Map<
          string,
          Promise<{ logistics?: { mode?: string }[] }>
        >();
        const rows = await Promise.all(
          items.map(async (item) => {
            const category = item.category_id as string;
            if (!categories.has(category)) {
              categories.set(
                category,
                meli.get(`/categories/${category}/shipping_preferences`),
              );
            }
            const [flex, preferences] = await Promise.all([
              meli.get<{ has_flex: boolean }>(
                `/flex/sites/MLA/items/${item.id}/v2`,
              ),
              categories.get(category)!,
            ]);
            const shipping = (item.shipping ?? {}) as {
              tags?: string[];
              mode?: string;
              logistic_type?: string;
            };
            return {
              item_id: item.id,
              has_flex: flex.has_flex,
              shipping_mode: shipping.mode ?? null,
              logistic_type: shipping.logistic_type ?? null,
              flex_tags: (shipping.tags ?? []).filter((tag) =>
                tag.startsWith('self_service'),
              ),
              category_id: category,
              category_allows_me2: (preferences.logistics ?? []).some(
                (l) => l.mode === 'me2',
              ),
            };
          }),
        );
        return { rows, missing };
      }),
  );
}
