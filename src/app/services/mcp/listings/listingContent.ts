import { ToolInputError } from 'src/app/controllers/mcp/tools/toolKit';
import { MeliApiException } from 'src/core/drivers/repositories/mercadolibre/http/error/MeliApiException';
import type { MeliReadService } from '../MeliReadService';
import { PROTECTED_ATTRIBUTES } from './editPlan';

export interface ItemAttribute {
  id: string;
  name?: string;
  value_id: string | null;
  value_name: string | null;
}

export interface ItemPicture {
  id: string;
  secure_url?: string;
  size?: string;
}

/** The parts of a listing this module reads and edits. */
export interface MeliListing {
  id: string;
  seller_id: number;
  title: string;
  family_name?: string | null;
  status: string;
  sold_quantity: number;
  catalog_listing?: boolean;
  category_id: string;
  user_product_id?: string | null;
  permalink?: string;
  pictures: ItemPicture[];
  attributes: ItemAttribute[];
  variations?: unknown[];
  item_relations?: { id: string }[];
}

export interface CategoryAttribute {
  id: string;
  name: string;
  value_type: string;
  tags?: Record<string, boolean>;
  values?: { id: string; name: string }[];
  value_max_length?: number;
  allowed_units?: { id: string; name: string }[];
}

export interface CategoryRules {
  maxTitleLength: number;
  maxPictures: number;
  maxDescriptionLength: number;
  attributes: Map<string, CategoryAttribute>;
}

export interface Sibling {
  item_id: string;
  status: string;
  sold_quantity: number;
  catalog_listing: boolean;
}

/** Why a part of the listing can't be edited, or null when it can. */
export interface Editability {
  title: string | null;
  attributes: string | null;
  pictures: string | null;
  description: string | null;
}

const LISTING_FIELDS = [
  'id',
  'seller_id',
  'title',
  'family_name',
  'status',
  'sold_quantity',
  'catalog_listing',
  'category_id',
  'user_product_id',
  'permalink',
  'pictures',
  'attributes',
  'variations',
  'item_relations',
].join(',');

const CATEGORY_CACHE_MS = 60 * 60 * 1000;
const categoryCache = new Map<string, { at: number; rules: CategoryRules }>();

/** A listing of this account; anything else is reported as unknown. */
export async function readListing(
  meli: MeliReadService,
  itemId: string,
): Promise<MeliListing> {
  try {
    const item = await meli.get<MeliListing>(`/items/${itemId}`, {
      attributes: LISTING_FIELDS,
      // N/A attributes only come back with this flag.
      include_internal_attributes: true,
    });
    if (String(item.seller_id) === meli.sellerId) return item;
  } catch (error) {
    if (!(error instanceof MeliApiException && error.getStatus() === 404)) {
      throw error;
    }
  }
  throw new ToolInputError(`${itemId} no existe o no es de la cuenta.`);
}

/** Plain-text description; null when the listing has none yet. */
export async function readDescription(
  meli: MeliReadService,
  itemId: string,
): Promise<string | null> {
  try {
    const { plain_text } = await meli.get<{ plain_text?: string }>(
      `/items/${itemId}/description`,
    );
    return plain_text ?? '';
  } catch (error) {
    if (error instanceof MeliApiException && error.getStatus() === 404) {
      return null;
    }
    throw error;
  }
}

export async function categoryRules(
  meli: MeliReadService,
  categoryId: string,
): Promise<CategoryRules> {
  const cached = categoryCache.get(categoryId);
  if (cached && Date.now() - cached.at < CATEGORY_CACHE_MS) return cached.rules;
  const [category, attributes] = await Promise.all([
    meli.get<{ settings?: Record<string, number> }>(
      `/categories/${categoryId}`,
    ),
    meli.get<CategoryAttribute[]>(`/categories/${categoryId}/attributes`),
  ]);
  const settings = category.settings ?? {};
  const rules: CategoryRules = {
    maxTitleLength: settings.max_title_length ?? 60,
    maxPictures: settings.max_pictures_per_item ?? 12,
    maxDescriptionLength: settings.max_description_length ?? 50000,
    attributes: new Map(
      attributes.map((attribute) => [attribute.id, attribute]),
    ),
  };
  categoryCache.set(categoryId, { at: Date.now(), rules });
  return rules;
}

/**
 * Other listings of the same User Product. ML copies title (family_name),
 * attributes and pictures to all of them on its own.
 */
export async function siblingsOf(
  meli: MeliReadService,
  item: MeliListing,
): Promise<Sibling[]> {
  if (!item.user_product_id) return [];
  const { results } = await meli.get<{ results: string[] }>(
    `/users/${meli.sellerId}/items/search`,
    { user_product_id: item.user_product_id, limit: 20 },
  );
  const others = results.filter((id) => id !== item.id);
  const { items } = await meli.fetchItems(others, [
    'id',
    'status',
    'sold_quantity',
    'catalog_listing',
  ]);
  return items.map((sibling) => ({
    item_id: sibling.id,
    status: String(sibling.status),
    sold_quantity: Number(sibling.sold_quantity ?? 0),
    catalog_listing: sibling.catalog_listing === true,
  }));
}

/** In the User Products model the visible title comes from family_name. */
export function titleField(item: MeliListing): 'family_name' | 'title' {
  return item.family_name ? 'family_name' : 'title';
}

export function currentTitle(item: MeliListing): string {
  return item.family_name || item.title;
}

export function editability(
  item: MeliListing,
  siblings: Sibling[],
): Editability {
  const catalog = item.catalog_listing
    ? `${item.id} es una publicación de catálogo: título, fotos y ficha técnica vienen del producto de catálogo.${
        item.item_relations?.length
          ? ` Editá la publicación relacionada (${item.item_relations.map((r) => r.id).join(', ')}).`
          : ''
      }`
    : null;
  const closed =
    item.status === 'closed' ? `${item.id} está finalizada.` : null;

  let title: string | null = closed ?? catalog;
  if (!title) {
    const sold = [
      item,
      ...siblings.map((s) => ({
        id: s.item_id,
        sold_quantity: s.sold_quantity,
      })),
    ]
      .filter((listing) => listing.sold_quantity > 0)
      .map((listing) => listing.id);
    if (sold.length) {
      title = item.family_name
        ? `Mercado Libre no deja cambiar el título (family_name) cuando alguna publicación del mismo producto tiene ventas: ${sold.join(', ')}.`
        : `Mercado Libre no deja cambiar el título de una publicación con ventas.`;
    }
  }

  const variations = item.variations?.length
    ? `${item.id} tiene variaciones: sus fotos se editan por variación.`
    : null;

  return {
    title,
    attributes: closed ?? catalog,
    pictures: closed ?? catalog ?? variations,
    description: closed,
  };
}

/** What get_listing_content shows of an attribute. */
export function attributeView(attribute: ItemAttribute, rules: CategoryRules) {
  const definition = rules.attributes.get(attribute.id);
  return {
    id: attribute.id,
    name: attribute.name ?? definition?.name ?? attribute.id,
    value:
      attribute.value_id === '-1'
        ? 'no aplica'
        : (attribute.value_name ?? null),
    editable: !(
      definition?.tags?.read_only ||
      definition?.tags?.fixed ||
      PROTECTED_ATTRIBUTES[attribute.id]
    ),
  };
}
