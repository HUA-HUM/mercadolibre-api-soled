/** Read endpoints search_ml_api can suggest. Hand-picked and checked against ML. */
export interface ApiEndpoint {
  path_template: string;
  description: string;
  /** Extra words people may use to ask for it. */
  keywords: string;
  api_version?: string;
  headers?: Record<string, string>;
  note?: string;
}

export const API_CATALOG: ApiEndpoint[] = [
  {
    path_template: '/users/{seller_id}',
    description:
      'Datos del vendedor: reputación (seller_reputation), nivel, ventas completadas y canceladas, tags.',
    keywords:
      'reputacion nivel medalla termometro cuenta vendedor mercadolider',
  },
  {
    path_template: '/users/{seller_id}/items/search',
    description:
      'Ids de las publicaciones del vendedor. Filtros: status, sub_status, catalog_listing, seller_sku, offset, limit (offset máximo 1000).',
    keywords: 'publicaciones listado items buscar sku estado pausadas activas',
  },
  {
    path_template: '/items/{item_id}',
    description:
      'Detalle de una publicación: precio, stock, estado, atributos, envío, fotos, variaciones.',
    keywords: 'publicacion item detalle atributos stock precio fotos',
  },
  {
    path_template: '/items/{item_id}/description',
    description: 'Descripción de una publicación.',
    keywords: 'descripcion texto',
  },
  {
    path_template: '/item/{item_id}/performance',
    description:
      'Calidad de la publicación: score, nivel y acciones pendientes.',
    keywords: 'calidad performance salud health puntaje',
  },
  {
    path_template: '/visits/items',
    description:
      'Visitas totales de publicaciones. Query: ids (separados por coma).',
    keywords: 'visitas trafico vistas',
  },
  {
    path_template: '/items/{item_id}/visits/time_window',
    description:
      'Visitas por día de una publicación. Query: last (días), unit=day.',
    keywords: 'visitas por dia serie trafico',
  },
  {
    path_template: '/items/{item_id}/price_to_win',
    description:
      'Precio para ganar la ficha de catálogo y estado de competencia.',
    keywords: 'catalogo precio ganador competencia buybox',
    note: 'Query: siteId=MLA, version=v2.',
  },
  {
    path_template: '/items/{item_id}/prices',
    description:
      'Precios vigentes de la publicación, incluidos los escalones por cantidad.',
    keywords: 'precios por cantidad mayorista b2b escalones',
    headers: { 'show-all-prices': 'true' },
    note: 'Query: display_version=true.',
  },
  {
    path_template: '/items/{item_id}/sale_price',
    description:
      'Precio de venta efectivo de la publicación (con promoción si tiene).',
    keywords: 'precio venta promocion efectivo final',
    note: 'Query: context=channel_marketplace.',
  },
  {
    path_template: '/categories/{category_id}',
    description: 'Datos de una categoría y su ruta.',
    keywords: 'categoria rubro',
  },
  {
    path_template: '/categories/{category_id}/attributes',
    description: 'Atributos de una categoría y cuáles son obligatorios.',
    keywords: 'atributos ficha tecnica obligatorios',
  },
  {
    path_template: '/categories/{category_id}/shipping_preferences',
    description: 'Modos de envío que admite una categoría.',
    keywords: 'envio flex categoria logistica',
  },
  {
    path_template: '/sites/MLA/domain_discovery/search',
    description: 'Sugiere categoría a partir de un título. Query: q.',
    keywords: 'predecir categoria titulo dominio',
  },
  {
    path_template: '/orders/search',
    description:
      'Órdenes del vendedor. Query: seller, order.status, order.date_created.from/to, sort=date_desc, offset, limit.',
    keywords: 'ordenes ventas pedidos compras',
  },
  {
    path_template: '/orders/{order_id}',
    description: 'Detalle de una orden: ítems, pagos, envío, comprador.',
    keywords: 'orden venta pedido detalle',
  },
  {
    path_template: '/orders/{order_id}/billing_info',
    description: 'Datos del comprador para facturar.',
    keywords: 'factura facturacion comprador cuit dni datos fiscales',
  },
  {
    path_template: '/orders/{order_id}/discounts',
    description: 'Descuentos y cupones aplicados a una orden.',
    keywords: 'descuentos cupon orden',
  },
  {
    path_template: '/packs/{pack_id}',
    description: 'Carrito: las órdenes que forman un pack.',
    keywords: 'carrito pack paquete',
  },
  {
    path_template: '/shipments/{shipment_id}',
    description: 'Envío: estado, destino, tracking.',
    keywords: 'envio tracking seguimiento despacho',
    headers: { 'x-format-new': 'true' },
  },
  {
    path_template: '/shipments/{shipment_id}/history',
    description: 'Historial de estados de un envío.',
    keywords: 'tracking seguimiento historial envio',
  },
  {
    path_template: '/seller-promotions/users/{seller_id}',
    description: 'Promociones y campañas del vendedor.',
    keywords: 'promociones campañas ofertas descuentos',
    note: 'Query: app_version=v2.',
  },
  {
    path_template: '/seller-promotions/items/{item_id}',
    description:
      'Promociones de una publicación, con precios mínimo, máximo y sugerido.',
    keywords: 'promociones publicacion oferta',
    note: 'Query: app_version=v2.',
  },
  {
    path_template: '/seller-promotions/promotions/{promotion_id}/items',
    description: 'Publicaciones de una promoción.',
    keywords: 'items promocion campaña',
    note: 'Query: promotion_type, app_version=v2.',
  },
  {
    path_template: '/user-products/{user_product_id}/stock',
    description: 'Stock real por ubicación (Full y depósito propio).',
    keywords: 'stock full deposito inventario fulfillment',
  },
  {
    path_template: '/flex/sites/MLA/items/{item_id}/v2',
    description: 'Si la publicación tiene Flex activo.',
    keywords: 'flex envio mismo dia',
  },
  {
    path_template: '/billing/integration/monthly/periods',
    description:
      'Períodos de facturación de Mercado Libre (cargos al vendedor).',
    keywords: 'facturacion cargos comisiones periodos',
    note: 'Query: group=ML, document_type=BILL, offset, limit.',
  },
  {
    path_template: '/advertising/advertisers',
    description: 'Anunciantes de Product Ads de la cuenta.',
    keywords: 'publicidad ads anuncios',
    api_version: '1',
    note: 'Query: product_id=PADS.',
  },
  {
    path_template: '/catalog_suggestions/users/{seller_id}/quota',
    description:
      'Cupo disponible para sugerir fichas de catálogo (Brand Central).',
    keywords: 'catalogo fichas cupo brand central',
  },
  {
    path_template: '/products/{catalog_product_id}',
    description: 'Ficha de catálogo.',
    keywords: 'catalogo ficha producto',
  },
  {
    path_template: '/questions/search',
    description:
      'Preguntas de compradores. Query: seller_id, status=UNANSWERED, api_version=4.',
    keywords: 'preguntas consultas compradores',
    note: 'Hoy ML no da permiso a esta integración.',
  },
  {
    path_template: '/post-purchase/v1/claims/search',
    description: 'Reclamos y mediaciones.',
    keywords: 'reclamos mediaciones devoluciones',
    note: 'Hoy ML no da permiso a esta integración.',
  },
];

const normalize = (text: string) =>
  text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Endpoints whose words best match the question. Plain word overlap, no AI. */
export function searchApiCatalog(question: string, limit = 5): ApiEndpoint[] {
  const words = normalize(question)
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3);
  return API_CATALOG.map((endpoint) => {
    const haystack = normalize(
      `${endpoint.path_template} ${endpoint.description} ${endpoint.keywords}`,
    );
    const score = words.filter((word) => haystack.includes(word)).length;
    return { endpoint, score };
  })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ endpoint }) => endpoint);
}

/** API versions some paths need when the caller doesn't say. */
export function defaultApiVersion(path: string): string | undefined {
  return path.startsWith('/advertising/') ? '1' : undefined;
}
