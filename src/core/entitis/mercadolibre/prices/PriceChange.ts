/** A change asked for by the client, before resolving SKUs or reading prices. */
export type PriceChangeRequest =
  | {
      mode: 'final';
      prices: { meli_item_id?: string; sku?: string; price: number }[];
    }
  | {
      mode: 'percent';
      percent: number;
      meli_item_ids: string[];
      skus: string[];
    };

export interface PriceChangePlanItem {
  meli_item_id: string;
  sku: string | null;
  title: string;
  listing_type_id: string | null;
  status: string;
  current_price: number;
  new_price: number;
  /** Change vs the current price, in %, rounded to 2 decimals. */
  change_pct: number;
}

export interface PriceChangeRejection {
  /** The MLA or SKU the client sent. */
  ref: string;
  reason: string;
}

export interface PriceChangePlan {
  items: PriceChangePlanItem[];
  /** MLAs whose new price equals the current one: nothing to send. */
  unchanged: string[];
  rejected: PriceChangeRejection[];
}

export interface PriceChangeJobItem {
  meli_item_id: string;
  sku: string | null;
  previous_price: number;
  new_price: number;
}

export interface PriceChangeJobData {
  items: PriceChangeJobItem[];
  requested_at: string;
  source: 'mcp';
}

export interface PriceChangeItemResult {
  meli_item_id: string;
  previous_price: number;
  requested_price: number;
  /** The call to ML did not fail. */
  ok: boolean;
  /** ML has the requested price loaded (only when ok). */
  changed?: boolean;
  applied_price?: number | null;
  status?: string;
  error?: { status?: number; code?: string; message: string };
}

export interface PriceChangeJobProgress {
  processed: number;
  total: number;
  results: PriceChangeItemResult[];
}

/** Thrown for input the client can fix; its message is shown to them as is. */
export class PriceChangeInputError extends Error {}
