export interface MeliItemPrice {
  meli_item_id: string;
  title: string;
  sku: string | null;
  price: number | null;
  currency: string | null;
  listing_type_id: string | null;
  status: string;
  logistic_type: string | null;
}
