import type { MeliItem } from 'src/app/services/mcp/MeliReadService';

/** Attributes asked for when listing items: enough for a row, not the whole item. */
export const ROW_ATTRIBUTES = [
  'id',
  'title',
  'status',
  'sub_status',
  'available_quantity',
  'price',
  'listing_type_id',
  'catalog_listing',
  'seller_custom_field',
  'attributes',
  'shipping',
  'user_product_id',
  'variations',
  'permalink',
];

type Attribute = { id?: string; value_name?: string | null };

export function skuOf(item: MeliItem): string | null {
  const attribute = (item.attributes as Attribute[] | undefined)?.find(
    (entry) => entry.id === 'SELLER_SKU',
  );
  return (
    (item.seller_custom_field as string | null) || attribute?.value_name || null
  );
}

export function itemRow(item: MeliItem) {
  const shipping = (item.shipping ?? {}) as { logistic_type?: string };
  return {
    item_id: item.id,
    title: item.title,
    sku: skuOf(item),
    status: item.status,
    sub_status: item.sub_status,
    price: item.price,
    available_quantity: item.available_quantity,
    listing_type: item.listing_type_id,
    logistic_type: shipping.logistic_type ?? null,
    catalog_listing: item.catalog_listing ?? false,
  };
}
