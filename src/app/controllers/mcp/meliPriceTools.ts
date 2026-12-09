import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import {
  MAX_ITEMS_PER_BATCH,
  PriceChangePlanService,
} from 'src/app/services/prices/PriceChangePlanService';
import { PriceChangeQueueService } from 'src/app/services/prices/PriceChangeQueueService';
import {
  PriceChangeInputError,
  PriceChangePlan,
  PriceChangeRequest,
} from 'src/core/entitis/mercadolibre/prices/PriceChange';

export interface PriceToolDeps {
  planService: PriceChangePlanService;
  queueService: PriceChangeQueueService;
}

const MAX_LOOKUP_REFS = 50;
const MAX_ROWS = 100;
const logger = new Logger('McpPriceTools');

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

const changeShape = {
  modo: z
    .enum(['precio_final', 'porcentaje'])
    .describe(
      'precio_final: cada MLA o SKU con su precio nuevo (en "precios"). porcentaje: el mismo % sobre el precio actual de cada MLA/SKU (en "mlas"/"skus").',
    ),
  precios: z
    .array(
      z.object({
        mla: z.string().max(30).optional().describe('Ej. MLA1234567890.'),
        sku: z.string().max(100).optional(),
        precio: z.number().positive().describe('Precio final en ARS.'),
      }),
    )
    .max(MAX_ITEMS_PER_BATCH)
    .optional()
    .describe(
      'Solo con modo precio_final. Cada entrada lleva mla o sku, no los dos.',
    ),
  porcentaje: z
    .number()
    .min(-90)
    .max(300)
    .optional()
    .describe('Solo con modo porcentaje. 10 sube 10 %, -5 baja 5 %.'),
  mlas: z
    .array(z.string().max(30))
    .max(MAX_ITEMS_PER_BATCH)
    .optional()
    .describe('Solo con modo porcentaje.'),
  skus: z
    .array(z.string().max(100))
    .max(MAX_ITEMS_PER_BATCH)
    .optional()
    .describe(
      'Solo con modo porcentaje: aplica a todas las publicaciones del SKU.',
    ),
};

type ChangeArgs = {
  modo: 'precio_final' | 'porcentaje';
  precios?: { mla?: string; sku?: string; precio: number }[];
  porcentaje?: number;
  mlas?: string[];
  skus?: string[];
};

function toRequest(args: ChangeArgs): PriceChangeRequest {
  if (args.modo === 'precio_final') {
    if (!args.precios?.length) {
      throw new PriceChangeInputError(
        'Con modo precio_final hay que mandar "precios".',
      );
    }
    return {
      mode: 'final',
      prices: args.precios.map((entry) => ({
        meli_item_id: entry.mla,
        sku: entry.sku,
        price: entry.precio,
      })),
    };
  }
  if (args.porcentaje === undefined || args.porcentaje === 0) {
    throw new PriceChangeInputError(
      'Con modo porcentaje hay que mandar "porcentaje" distinto de 0.',
    );
  }
  return {
    mode: 'percent',
    percent: args.porcentaje,
    meli_item_ids: args.mlas ?? [],
    skus: args.skus ?? [],
  };
}

function summarizePlan(plan: PriceChangePlan) {
  return {
    a_cambiar: plan.items.length,
    suben: plan.items.filter((item) => item.new_price > item.current_price)
      .length,
    bajan: plan.items.filter((item) => item.new_price < item.current_price)
      .length,
    sin_cambio: plan.unchanged,
    rechazados: plan.rejected.map((rejection) => ({
      ref: rejection.ref,
      motivo: rejection.reason,
    })),
  };
}

function describePlan(plan: PriceChangePlan) {
  return {
    ...summarizePlan(plan),
    items: plan.items.slice(0, MAX_ROWS).map((item) => ({
      mla: item.meli_item_id,
      sku: item.sku,
      titulo: item.title,
      tipo: item.listing_type_id,
      estado: item.status,
      precio_actual: item.current_price,
      precio_nuevo: item.new_price,
      variacion_pct: item.change_pct,
    })),
    items_truncado: plan.items.length > MAX_ROWS,
  };
}

async function runTool(
  tool: string,
  handler: () => Promise<unknown>,
): Promise<CallToolResult> {
  try {
    const data = await handler();
    return { content: [{ type: 'text', text: JSON.stringify(data) }] };
  } catch (error) {
    const known = error instanceof PriceChangeInputError;
    if (!known) {
      logger.error(`${tool}: ${(error as Error)?.message ?? String(error)}`);
    }
    const message = known
      ? (error as Error).message
      : 'Falló la consulta a MercadoLibre. Probá de nuevo en unos minutos.';
    return { content: [{ type: 'text', text: message }], isError: true };
  }
}

export function registerPriceTools(
  server: McpServer,
  deps: PriceToolDeps,
): void {
  server.registerTool(
    'ver_precios',
    {
      title: 'Ver precios',
      description:
        'Precio actual en MercadoLibre de publicaciones por MLA o por SKU (un SKU trae todas sus publicaciones). Devuelve título, SKU, listing type, estado y tipo de logística. Lee en vivo de ML.',
      inputSchema: {
        mlas: z.array(z.string().max(30)).max(MAX_LOOKUP_REFS).optional(),
        skus: z.array(z.string().max(100)).max(MAX_LOOKUP_REFS).optional(),
      },
      annotations: READ_ONLY,
    },
    ({ mlas, skus }) =>
      runTool('ver_precios', async () => {
        if (!mlas?.length && !skus?.length) {
          throw new PriceChangeInputError('Mandá al menos un MLA o un SKU.');
        }
        const { items, not_found } = await deps.planService.lookup({
          meli_item_ids: mlas ?? [],
          skus: skus ?? [],
        });
        return {
          encontrados: items.length,
          no_encontrados: not_found,
          items: items.slice(0, MAX_ROWS).map((item) => ({
            mla: item.meli_item_id,
            sku: item.sku,
            titulo: item.title,
            precio: item.price,
            moneda: item.currency,
            tipo: item.listing_type_id,
            estado: item.status,
            logistica: item.logistic_type,
          })),
          items_truncado: items.length > MAX_ROWS,
        };
      }),
  );

  server.registerTool(
    'previsualizar_cambio_precios',
    {
      title: 'Previsualizar cambio de precios',
      description: `Calcula, sin cambiar nada, el precio actual y el nuevo de cada publicación. Usalo SIEMPRE antes de encolar y mostrale el resultado al usuario. Hasta ${MAX_ITEMS_PER_BATCH} publicaciones.`,
      inputSchema: changeShape,
      annotations: READ_ONLY,
    },
    (args) =>
      runTool('previsualizar_cambio_precios', async () =>
        describePlan(await deps.planService.plan(toRequest(args))),
      ),
  );

  server.registerTool(
    'encolar_cambio_precios',
    {
      title: 'Encolar cambio de precios',
      description:
        'Cambia los precios en MercadoLibre: recalcula con los precios de este momento (igual que la previsualización) y encola el lote. Solo después de que el usuario confirme la previsualización. Ojo: volver a encolar un porcentaje lo aplica otra vez sobre el precio ya cambiado. Devuelve el lote_id para seguirlo con estado_cambio_precios.',
      inputSchema: changeShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (args) =>
      runTool('encolar_cambio_precios', async () => {
        const plan = await deps.planService.plan(toRequest(args));
        if (plan.items.length === 0) {
          return {
            encolado: false,
            motivo: 'No hay precios para cambiar.',
            ...describePlan(plan),
          };
        }
        const loteId = await deps.queueService.enqueue(plan);
        return {
          encolado: true,
          lote_id: loteId,
          ...summarizePlan(plan),
          siguiente_paso: 'Consultá estado_cambio_precios con este lote_id.',
        };
      }),
  );

  server.registerTool(
    'estado_cambio_precios',
    {
      title: 'Estado de un cambio de precios',
      description:
        'Cómo va un lote: cuántos se aplicaron, cuántos ML aceptó pero no aplicó (no_aplicados) y cuántos fallaron, con el detalle por MLA (primero los problemas). Sin lote_id lista los últimos lotes.',
      inputSchema: {
        lote_id: z.string().max(64).optional(),
      },
      annotations: READ_ONLY,
    },
    ({ lote_id }) =>
      runTool('estado_cambio_precios', async () => {
        if (!lote_id) {
          return { lotes: await deps.queueService.listRecent(10) };
        }
        const batch = await deps.queueService.getBatch(lote_id, MAX_ROWS);
        if (!batch) {
          throw new PriceChangeInputError(
            `No existe el lote ${lote_id} (los lotes se guardan 7 días).`,
          );
        }
        return batch;
      }),
  );
}
