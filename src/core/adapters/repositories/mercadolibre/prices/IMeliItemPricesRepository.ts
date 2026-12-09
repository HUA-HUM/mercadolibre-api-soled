import { MeliItemPrice } from 'src/core/entitis/mercadolibre/prices/MeliItemPrice';

export interface IMeliItemPricesRepository {
  /** Items of the configured seller among `ids`; unknown or foreign ids are left out. */
  getByIds(ids: string[]): Promise<MeliItemPrice[]>;

  /** Item ids the seller has published under this SKU, any status. */
  findIdsBySku(sku: string): Promise<string[]>;
}
