import { ToolInputError } from 'src/app/controllers/mcp/tools/toolKit';
import type { MeliReadService } from '../MeliReadService';
import type { Period } from './period';

const METRICS =
  'clicks,prints,ctr,cost,cpc,acos,total_amount,units_quantity,direct_amount,indirect_amount';
const V2 = { 'Api-Version': '2' };

export type AdsMetrics = Record<string, number>;

let advertiserId: number | null = null;

/** The account's Product Ads advertiser (cached: it never changes). */
export async function productAdsAdvertiser(
  meli: MeliReadService,
): Promise<number> {
  if (advertiserId) return advertiserId;
  const { advertisers } = await meli.get<{
    advertisers: { advertiser_id: number; site_id: string }[];
  }>(
    '/advertising/advertisers',
    { product_id: 'PADS' },
    { 'Api-Version': '1' },
  );
  const found = advertisers.find((a) => a.site_id === 'MLA');
  if (!found) throw new ToolInputError('La cuenta no tiene Product Ads.');
  advertiserId = found.advertiser_id;
  return advertiserId;
}

const base = (advertiser: number) =>
  `/advertising/MLA/advertisers/${advertiser}/product_ads`;

export async function adsByCampaign(meli: MeliReadService, period: Period) {
  const advertiser = await productAdsAdvertiser(meli);
  const data = await meli.get<{
    results: {
      id: number;
      name: string;
      status: string;
      strategy?: string;
      acos_target?: number;
      metrics: AdsMetrics;
    }[];
    metrics_summary: AdsMetrics;
  }>(
    `${base(advertiser)}/campaigns/search`,
    {
      date_from: period.from,
      date_to: period.to,
      metrics: METRICS,
      metrics_summary: 'true',
      limit: 50,
    },
    V2,
  );
  return {
    summary: data.metrics_summary,
    campaigns: data.results.map((c) => ({
      campaign_id: c.id,
      name: c.name,
      status: c.status,
      strategy: c.strategy,
      acos_target: c.acos_target,
      metrics: c.metrics,
    })),
  };
}

export async function adsDaily(meli: MeliReadService, period: Period) {
  const advertiser = await productAdsAdvertiser(meli);
  const data = await meli.get<{ results: (AdsMetrics & { date: string })[] }>(
    `${base(advertiser)}/campaigns/search`,
    {
      date_from: period.from,
      date_to: period.to,
      metrics: 'clicks,prints,cost,acos,total_amount,units_quantity',
      metrics_summary: 'true',
      aggregation_type: 'DAILY',
    },
    V2,
  );
  return data.results;
}

export async function adsForItem(
  meli: MeliReadService,
  itemId: string,
  period: Period,
) {
  const advertiser = await productAdsAdvertiser(meli);
  const data = await meli.get<{
    results: {
      item_id: string;
      status: string;
      campaign_id: number;
      metrics: AdsMetrics;
    }[];
  }>(
    `${base(advertiser)}/ads/search`,
    {
      date_from: period.from,
      date_to: period.to,
      metrics: METRICS,
      'filters[item_id]': itemId,
      limit: 10,
    },
    V2,
  );
  return data.results;
}
