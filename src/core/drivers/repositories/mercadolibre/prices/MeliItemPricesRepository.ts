import { Inject, Injectable } from '@nestjs/common';
import type { IMeliHttpClient } from 'src/core/adapters/repositories/mercadolibre/http/IMeliHttpClient';
import { IMeliItemPricesRepository } from 'src/core/adapters/repositories/mercadolibre/prices/IMeliItemPricesRepository';
import { MeliItemPrice } from 'src/core/entitis/mercadolibre/prices/MeliItemPrice';
import { getMeliSellerId } from '../getSeller/getMeliSellerId';

// One GET /items/{id} per listing: ML answers the multiget (/items?ids=)
// with an intermittent 403 "Resource deprecated" for this app.
const ITEMS_IN_PARALLEL = 8;
const ITEM_ATTRIBUTES = [
  'id',
  'title',
  'price',
  'currency_id',
  'listing_type_id',
  'status',
  'seller_id',
  'seller_custom_field',
  'attributes',
  'shipping',
].join(',');

interface MeliItemResponse {
  id: string;
  title?: string;
  price?: number | string | null;
  currency_id?: string | null;
  listing_type_id?: string | null;
  status?: string;
  seller_id?: number | string;
  seller_custom_field?: string | null;
  attributes?: { id?: string; value_name?: string | null }[];
  shipping?: { logistic_type?: string | null } | null;
}

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function skuOf(item: MeliItemResponse): string | null {
  const fromAttribute = item.attributes?.find(
    (attribute) => attribute.id === 'SELLER_SKU',
  )?.value_name;
  return item.seller_custom_field || fromAttribute || null;
}

@Injectable()
export class MeliItemPricesRepository implements IMeliItemPricesRepository {
  constructor(
    @Inject('IMeliHttpClient')
    private readonly httpClient: IMeliHttpClient,
  ) {}

  async getByIds(ids: string[]): Promise<MeliItemPrice[]> {
    const sellerId = getMeliSellerId();
    const items: MeliItemPrice[] = [];

    for (let index = 0; index < ids.length; index += ITEMS_IN_PARALLEL) {
      const responses = await Promise.all(
        ids
          .slice(index, index + ITEMS_IN_PARALLEL)
          .map((id) => this.fetchItem(id)),
      );
      for (const item of responses) {
        // Missing (404) or another seller's listing: never report or touch it.
        if (!item || String(item.seller_id) !== sellerId) continue;
        items.push(this.toItemPrice(item));
      }
    }
    return items;
  }

  async findIdsBySku(sku: string): Promise<string[]> {
    const sellerId = getMeliSellerId();
    const query = new URLSearchParams({ seller_sku: sku });
    const search = await this.httpClient.get<{ results?: string[] }>(
      `/users/${sellerId}/items/search?${query.toString()}`,
    );
    return search?.results ?? [];
  }

  private fetchItem(id: string): Promise<MeliItemResponse | null> {
    const query = new URLSearchParams({ attributes: ITEM_ATTRIBUTES });
    return this.httpClient.get<MeliItemResponse>(
      `/items/${id}?${query.toString()}`,
    );
  }

  private toItemPrice(item: MeliItemResponse): MeliItemPrice {
    return {
      meli_item_id: item.id,
      title: item.title ?? '',
      sku: skuOf(item),
      price: toNumberOrNull(item.price),
      currency: item.currency_id ?? null,
      listing_type_id: item.listing_type_id ?? null,
      status: item.status ?? 'unknown',
      logistic_type: item.shipping?.logistic_type ?? null,
    };
  }
}
