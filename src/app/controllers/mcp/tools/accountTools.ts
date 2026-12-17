import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MeliReadService } from 'src/app/services/mcp/MeliReadService';
import { defaultApiVersion, searchApiCatalog } from './apiCatalog';
import { READ_ONLY, ToolInputError, runTool } from './toolKit';

const MAX_RESPONSE_CHARS = 60_000;
const ML_ORIGIN = 'https://api.mercadolibre.com';

/** Builds the final path and refuses anything that would leave api.mercadolibre.com. */
export function buildApiPath(
  template: string,
  pathParams: Record<string, string>,
  sellerId: string,
): string {
  const path = template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value =
      name === 'seller_id' ? (pathParams[name] ?? sellerId) : pathParams[name];
    if (value === undefined) {
      throw new ToolInputError(`Falta el valor de {${name}} en path_params.`);
    }
    return encodeURIComponent(value);
  });
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    throw new ToolInputError(
      'El path tiene que empezar con "/" y ser de la API de Mercado Libre.',
    );
  }
  // Checked on the raw path: new URL() would quietly resolve the dots away.
  const segments = path.split('?')[0].split('/');
  if (
    new URL(path, ML_ORIGIN).origin !== ML_ORIGIN ||
    segments.includes('..') ||
    segments.includes('.')
  ) {
    throw new ToolInputError(
      'Solo se puede consultar la API de Mercado Libre.',
    );
  }
  return path;
}

export function registerAccountTools(
  server: McpServer,
  meli: MeliReadService,
): void {
  server.registerTool(
    'list_my_stores',
    {
      title: 'Tiendas autorizadas',
      description:
        'La tienda de Mercado Libre conectada (Soled tiene una sola): seller_id, nickname y sitio. No hace falta llamarla antes de las demás herramientas.',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    () =>
      runTool('list_my_stores', async () => {
        const user = await meli.get<Record<string, unknown>>(
          `/users/${meli.sellerId}`,
        );
        return {
          stores: [
            {
              seller_id: user.id,
              nickname: user.nickname,
              site_id: user.site_id,
              permalink: user.permalink,
            },
          ],
        };
      }),
  );

  server.registerTool(
    'search_ml_api',
    {
      title: 'Buscar endpoints de lectura',
      description:
        'Usala cuando ninguna otra herramienta cubre la pregunta: sugiere qué endpoint de lectura de Mercado Libre consultar (reputación, datos para facturar, envíos, tracking, visitas, categorías). No ejecuta nada. Después llamá ml_api_request con el path. Ejemplos: "reputación", "datos para facturar al comprador", "tracking del envío".',
      inputSchema: { question: z.string().min(2).max(200) },
      annotations: READ_ONLY,
    },
    ({ question }) =>
      runTool('search_ml_api', () => {
        const endpoints = searchApiCatalog(question);
        return Promise.resolve(
          endpoints.length
            ? { endpoints }
            : {
                endpoints: [],
                hint: 'No encontré un endpoint parecido. Probá con otras palabras.',
              },
        );
      }),
  );

  server.registerTool(
    'ml_api_request',
    {
      title: 'Consultar un endpoint GET',
      description:
        'Ejecuta una lectura GET contra https://api.mercadolibre.com, normalmente después de search_ml_api. Solo lectura y siempre ese host. Reemplazá los {placeholders} del path con path_params ({seller_id} se completa solo) y pasá los filtros en query. Si la respuesta es muy larga vuelve truncada (truncated=true).',
      inputSchema: {
        path_template: z
          .string()
          .min(1)
          .max(300)
          .describe('Ej. /orders/{order_id}/billing_info'),
        path_params: z.record(z.string(), z.string().max(100)).optional(),
        query: z
          .record(
            z.string(),
            z.union([z.string().max(300), z.number(), z.boolean()]),
          )
          .optional(),
        headers: z
          .record(z.string(), z.string().max(100))
          .optional()
          .describe('Solo los que indique search_ml_api, ej. x-format-new.'),
        api_version: z.string().max(10).optional(),
      },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool('ml_api_request', async () => {
        const path = buildApiPath(
          args.path_template,
          args.path_params ?? {},
          meli.sellerId,
        );
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(args.headers ?? {})) {
          if (/^(x-format-new|show-all-prices)$/i.test(name))
            headers[name] = value;
        }
        const apiVersion = args.api_version ?? defaultApiVersion(path);
        if (apiVersion) headers['Api-Version'] = apiVersion;

        const data = await meli.get<unknown>(path, args.query ?? {}, headers);
        const text = JSON.stringify(data);
        return text.length > MAX_RESPONSE_CHARS
          ? { path, truncated: true, data: text.slice(0, MAX_RESPONSE_CHARS) }
          : { path, truncated: false, data };
      }),
  );
}
