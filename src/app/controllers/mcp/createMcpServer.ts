import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { MeliReadService } from 'src/app/services/mcp/MeliReadService';
import { registerSalesTools, type SalesToolDeps } from './tools/salesTools';
import {
  type ListingEditToolDeps,
  registerListingEditTools,
} from './tools/listingEditTools';
import { registerAccountTools } from './tools/accountTools';
import {
  registerCatalogReadTools,
  registerListingTools,
} from './tools/listingTools';
import { registerLogisticsReadTools } from './tools/logisticsReadTools';
import { registerPostSaleReadTools } from './tools/postSaleReadTools';
import { type PriceToolDeps, registerPriceTools } from './tools/priceTools';
import { registerPromotionReadTools } from './tools/promotionReadTools';
import type { ToolContext } from './tools/toolKit';

export interface McpToolDeps
  extends PriceToolDeps, SalesToolDeps, ListingEditToolDeps {
  meli: MeliReadService;
}

const INSTRUCTIONS = `Mercado Libre de Soled (Argentina, ARS), una sola tienda. Todo se lee y se escribe en vivo sobre la cuenta real.

Precios (ver_precios, previsualizar_cambio_precios, encolar_cambio_precios, estado_cambio_precios):
1. previsualizar_cambio_precios y mostrarle al usuario cuántas suben, cuántas bajan, las rechazadas y una muestra de actual → nuevo.
2. Solo si confirma, encolar_cambio_precios con exactamente el mismo pedido.
3. estado_cambio_precios con el lote_id para ver cómo terminó.
- precio_final por MLA o SKU, o porcentaje sobre el precio actual (redondeado al peso). Un SKU con publicaciones a precios distintos no acepta precio_final.
- "aplicados" = ML tiene el precio nuevo; "no_aplicados" = ML respondió bien pero dejó otro precio; "fallidos" = ML rechazó el cambio.

Ventas, cargos y reportes: leen Mercado Libre en vivo. Los pesados (cargos de un período, ventas por provincia o logística, publicaciones sin ventas, períodos largos) pueden responder status "calculando": esperá un minuto y repetí la misma llamada con los mismos parámetros.

Editar publicaciones (título, descripción, atributos, fotos):
1. get_listing_content para ver lo actual, qué no se puede editar y qué otras publicaciones comparten el producto.
2. preview_listing_edit y mostrarle al usuario el antes → después y las advertencias.
3. Solo si confirma, confirm_listing_edit con ese preview_id. Para deshacer: preview_listing_revert con el edit_id y otra vez confirm_listing_edit.

Consultas: usá las herramientas específicas primero. Si ninguna cubre la pregunta, search_ml_api y después ml_api_request.

Las herramientas que cambian algo solo aparecen si la conexión se hizo con la clave de escritura.`;

export function createMcpServer(
  deps: McpToolDeps,
  context: ToolContext,
): McpServer {
  const server = new McpServer(
    { name: 'mercadolibre-api-soled', version: '2.1.0' },
    { instructions: INSTRUCTIONS },
  );
  registerPriceTools(server, deps, context);
  registerAccountTools(server, deps.meli);
  registerListingTools(server, deps.meli);
  registerCatalogReadTools(server, deps.meli);
  registerPromotionReadTools(server, deps.meli);
  registerLogisticsReadTools(server, deps.meli);
  registerPostSaleReadTools(server, deps.meli);
  registerSalesTools(server, deps, context);
  registerListingEditTools(server, deps, context);
  return server;
}
