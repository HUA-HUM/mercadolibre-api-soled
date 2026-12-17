import { Inject, Injectable } from '@nestjs/common';
import type { IMeliHttpClient } from 'src/core/adapters/repositories/mercadolibre/http/IMeliHttpClient';
import { MeliApiException } from 'src/core/drivers/repositories/mercadolibre/http/error/MeliApiException';
import { getMeliSellerId } from 'src/core/drivers/repositories/mercadolibre/getSeller/getMeliSellerId';

export type Query = Record<string, string | number | boolean | undefined>;
export type MeliItem = Record<string, unknown> & { id: string };

const ITEMS_IN_PARALLEL = 8;

export interface FetchedItems {
  items: MeliItem[];
  /** Ids that don't exist or belong to another seller. */
  missing: string[];
}

/** Read access to the ML API for the MCP tools: errors are thrown, never swallowed. */
@Injectable()
export class MeliReadService {
  constructor(
    @Inject('IMeliHttpClient')
    private readonly httpClient: IMeliHttpClient,
  ) {}

  get sellerId(): string {
    return getMeliSellerId();
  }

  async get<T>(
    path: string,
    query: Query = {},
    headers: Record<string, string> = {},
  ): Promise<T> {
    const params = Object.fromEntries(
      Object.entries(query).filter(([, value]) => value !== undefined),
    );
    return this.httpClient.getStrict<T>(path, { params, headers });
  }

  /**
   * One GET /items/{id} per listing (ML's multiget answers 403 for this app).
   * Listings of another seller are reported as missing and never returned.
   */
  async fetchItems(
    ids: string[],
    attributes?: string[],
  ): Promise<FetchedItems> {
    const items: MeliItem[] = [];
    const missing: string[] = [];
    for (let index = 0; index < ids.length; index += ITEMS_IN_PARALLEL) {
      const results = await Promise.all(
        ids.slice(index, index + ITEMS_IN_PARALLEL).map(async (id) => {
          try {
            const item = await this.get<MeliItem>(
              `/items/${id}`,
              attributes
                ? { attributes: [...attributes, 'seller_id'].join(',') }
                : {},
            );
            return String(item.seller_id) === this.sellerId ? item : null;
          } catch (error) {
            if (
              error instanceof MeliApiException &&
              error.getStatus() === 404
            ) {
              return null;
            }
            throw error;
          }
        }),
      );
      results.forEach((item, position) => {
        if (item) items.push(item);
        else missing.push(ids[index + position]);
      });
    }
    return { items, missing };
  }
}
