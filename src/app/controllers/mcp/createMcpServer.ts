import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { PriceToolDeps, registerPriceTools } from './meliPriceTools';

const INSTRUCTIONS = `Precios de las publicaciones de MercadoLibre de Soled (Argentina, ARS). Las herramientas leen y cambian precios en vivo sobre la cuenta real.

Cómo cambiar precios:
1. previsualizar_cambio_precios con el pedido y mostrale al usuario cuántas suben, cuántas bajan, las rechazadas y una muestra de actual → nuevo.
2. Solo si el usuario confirma, encolar_cambio_precios con exactamente el mismo pedido.
3. estado_cambio_precios con el lote_id para ver cómo terminó.

Reglas:
- precio_final por MLA o por SKU; porcentaje sobre el precio actual (redondeado al peso).
- Un SKU con publicaciones a precios distintos no acepta precio_final: hay que indicarlo por MLA. Con porcentaje, cada publicación mantiene su diferencia.
- Las publicaciones cerradas se rechazan. Máximo ${500} por lote.
- "aplicados" = ML tiene el precio nuevo; "no_aplicados" = ML respondió bien pero dejó otro precio (catálogo, topes, etc.); "fallidos" = ML rechazó el cambio.`;

export function createMcpServer(deps: PriceToolDeps): McpServer {
  const server = new McpServer(
    { name: 'mercadolibre-api-precios', version: '1.0.0' },
    { instructions: INSTRUCTIONS },
  );
  registerPriceTools(server, deps);
  return server;
}
