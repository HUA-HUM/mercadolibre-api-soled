import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ListingEditService } from 'src/app/services/mcp/listings/ListingEditService';
import {
  READ_ONLY,
  type ToolContext,
  WRITE,
  canWrite,
  normalizeItemId,
  runTool,
} from './toolKit';

export interface ListingEditToolDeps {
  listings: ListingEditService;
}

const itemId = z
  .string()
  .max(30)
  .describe('MLA de la publicación, ej. MLA1234567890.');

const attributeChange = z.object({
  id: z.string().max(60).describe('Id del atributo, ej. MODEL, COLOR, POWER.'),
  value: z
    .string()
    .max(255)
    .optional()
    .describe(
      'Valor en texto. En atributos de lista tiene que coincidir con una opción permitida. Con unidad si corresponde, ej. "100 W".',
    ),
  value_id: z
    .string()
    .max(30)
    .optional()
    .describe('Id de un valor permitido, como lo da get_category_attributes.'),
  not_applicable: z.boolean().optional().describe('Marcarlo como "no aplica".'),
  clear: z.boolean().optional().describe('Dejarlo vacío.'),
});

const pictureChange = z.object({
  add: z
    .array(z.string().max(2000))
    .max(12)
    .optional()
    .describe(
      'URLs públicas (http/https, JPG o PNG) de fotos nuevas; van después de las actuales.',
    ),
  remove: z
    .array(z.string().max(80))
    .max(12)
    .optional()
    .describe('Ids de fotos actuales a sacar (get_listing_content los lista).'),
  main: z
    .string()
    .max(2000)
    .optional()
    .describe('Id o URL de la foto que queda primera.'),
  order: z
    .array(z.string().max(2000))
    .max(12)
    .optional()
    .describe(
      'La lista final completa y en orden: ids actuales y/o URLs nuevas. No se combina con add, remove ni main.',
    ),
});

export function registerListingEditTools(
  server: McpServer,
  deps: ListingEditToolDeps,
  context: ToolContext,
): void {
  const { listings } = deps;

  server.registerTool(
    'get_listing_content',
    {
      title: 'Contenido de una publicación',
      description:
        'Todo lo editable de una publicación: título (y family_name), descripción, fotos con su id, ficha técnica (atributos), límites de la categoría, qué no se puede editar y por qué, y las otras publicaciones del mismo producto que comparten título, atributos y fotos. Usalo antes de editar.',
      inputSchema: { item_id: itemId },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool('get_listing_content', () =>
        listings.content(normalizeItemId(args.item_id)),
      ),
  );

  server.registerTool(
    'get_category_attributes',
    {
      title: 'Atributos de la categoría',
      description:
        'Los atributos (características de la ficha técnica) que admite la categoría de una publicación, con su valor actual, si son obligatorios o editables y las opciones permitidas. ids filtra a esos atributos; only_missing=true muestra solo los que la publicación no tiene cargados.',
      inputSchema: {
        item_id: itemId,
        ids: z.array(z.string().max(60)).max(30).optional(),
        only_missing: z.boolean().optional(),
      },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool('get_category_attributes', () =>
        listings.categoryAttributes(
          normalizeItemId(args.item_id),
          args.ids,
          args.only_missing,
        ),
      ),
  );

  server.registerTool(
    'list_listing_edits',
    {
      title: 'Historial de ediciones',
      description:
        'Ediciones de publicaciones hechas desde este MCP (se guardan 180 días), las más nuevas primero, con su edit_id para revertirlas. item_id filtra a una publicación.',
      inputSchema: {
        item_id: itemId.optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool('list_listing_edits', () =>
        listings.history(
          args.item_id ? normalizeItemId(args.item_id) : undefined,
          args.limit ?? 20,
        ),
      ),
  );

  if (!canWrite(context)) return;

  server.registerTool(
    'preview_listing_edit',
    {
      title: 'Previsualizar edición de una publicación',
      description: `[WRITE] Arma, sin tocar nada, el cambio de título, descripción, atributos y/o fotos de UNA publicación y muestra antes → después. Devuelve un preview_id para confirm_listing_edit (vence en 1 hora).
- title: en publicaciones User Products (casi todas) cambia family_name. Mercado Libre no lo deja cambiar si alguna publicación del mismo producto tiene ventas.
- description: texto plano completo (reemplaza la actual), sin HTML ni emojis; saltos de línea con \\n.
- attributes: solo los que cambian; el resto queda igual.
- pictures: add / remove / main, u order con la lista final.
Título, atributos y fotos se copian solos a las otras publicaciones del mismo producto; la descripción no. Las publicaciones de catálogo no admiten título, fotos ni atributos.`,
      inputSchema: {
        item_id: itemId,
        title: z.string().max(200).optional(),
        description: z.string().max(60000).optional(),
        attributes: z.array(attributeChange).max(40).optional(),
        pictures: pictureChange.optional(),
      },
      annotations: READ_ONLY,
    },
    ({ item_id, ...changes }) =>
      runTool('preview_listing_edit', () =>
        listings.preview(normalizeItemId(item_id), changes),
      ),
  );

  server.registerTool(
    'preview_listing_revert',
    {
      title: 'Previsualizar deshacer una edición',
      description:
        '[WRITE] Arma, sin tocar nada, el cambio que devuelve una publicación a como estaba antes de una edición hecha con este MCP (edit_id de confirm_listing_edit o list_listing_edits). Se confirma con confirm_listing_edit.',
      inputSchema: { edit_id: z.string().uuid() },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool('preview_listing_revert', () =>
        listings.previewRevert(args.edit_id),
      ),
  );

  server.registerTool(
    'confirm_listing_edit',
    {
      title: 'Aplicar edición de una publicación',
      description:
        '[WRITE] Aplica EXACTAMENTE una previsualización (de preview_listing_edit o preview_listing_revert) en Mercado Libre. Solo después de que el usuario la vio y dijo que sí. Obligatorio confirm=true. Si la publicación cambió desde la previsualización, no aplica nada. Devuelve lo que quedó en Mercado Libre y el edit_id para deshacerlo.',
      inputSchema: { preview_id: z.string().uuid(), confirm: z.literal(true) },
      annotations: WRITE,
    },
    (args) =>
      runTool('confirm_listing_edit', () => listings.confirm(args.preview_id)),
  );
}
