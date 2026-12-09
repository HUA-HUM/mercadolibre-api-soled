import type { IMeliItemPricesRepository } from 'src/core/adapters/repositories/mercadolibre/prices/IMeliItemPricesRepository';
import { MeliItemPrice } from 'src/core/entitis/mercadolibre/prices/MeliItemPrice';
import { PriceChangeInputError } from 'src/core/entitis/mercadolibre/prices/PriceChange';
import { PriceChangePlanService } from './PriceChangePlanService';

function item(
  id: string,
  price: number | null,
  overrides: Partial<MeliItemPrice> = {},
): MeliItemPrice {
  return {
    meli_item_id: id,
    title: `Item ${id}`,
    sku: null,
    price,
    currency: 'ARS',
    listing_type_id: 'gold_special',
    status: 'active',
    logistic_type: null,
    ...overrides,
  };
}

function buildService(
  items: MeliItemPrice[],
  skus: Record<string, string[]> = {},
) {
  const repo: IMeliItemPricesRepository = {
    getByIds: jest.fn((ids: string[]) =>
      Promise.resolve(items.filter((i) => ids.includes(i.meli_item_id))),
    ),
    findIdsBySku: jest.fn((sku: string) => Promise.resolve(skus[sku] ?? [])),
  };
  return new PriceChangePlanService(repo);
}

describe('PriceChangePlanService.plan', () => {
  it('sets a final price per MLA and reports the % change', async () => {
    const service = buildService([item('MLA1', 1000)]);

    const plan = await service.plan({
      mode: 'final',
      prices: [{ meli_item_id: 'mla1', price: 1100 }],
    });

    expect(plan.items).toEqual([
      expect.objectContaining({
        meli_item_id: 'MLA1',
        current_price: 1000,
        new_price: 1100,
        change_pct: 10,
      }),
    ]);
    expect(plan.rejected).toEqual([]);
  });

  it('applies a % over the current price, rounded to whole pesos', async () => {
    const service = buildService([item('MLA1', 23371.7)]);

    const plan = await service.plan({
      mode: 'percent',
      percent: 10,
      meli_item_ids: ['MLA1'],
      skus: [],
    });

    expect(plan.items[0].new_price).toBe(25709);
  });

  it('applies a % to every listing of a SKU, each keeping its own price', async () => {
    const service = buildService(
      [
        item('MLA1', 1000, { sku: 'S1' }),
        item('MLA2', 1200, { sku: 'S1', listing_type_id: 'gold_pro' }),
      ],
      { S1: ['MLA1', 'MLA2'] },
    );

    const plan = await service.plan({
      mode: 'percent',
      percent: -10,
      meli_item_ids: [],
      skus: ['S1'],
    });

    expect(plan.items.map((i) => [i.meli_item_id, i.new_price])).toEqual([
      ['MLA1', 900],
      ['MLA2', 1080],
    ]);
  });

  it('sets the same final price on every listing of a SKU when they share a price', async () => {
    const service = buildService([item('MLA1', 1000), item('MLA2', 1000)], {
      S1: ['MLA1', 'MLA2'],
    });

    const plan = await service.plan({
      mode: 'final',
      prices: [{ sku: 'S1', price: 1500 }],
    });

    expect(plan.items.map((i) => i.new_price)).toEqual([1500, 1500]);
  });

  it('rejects a final price for a SKU whose listings have different prices', async () => {
    const service = buildService([item('MLA1', 1000), item('MLA2', 1200)], {
      S1: ['MLA1', 'MLA2'],
    });

    const plan = await service.plan({
      mode: 'final',
      prices: [{ sku: 'S1', price: 1500 }],
    });

    expect(plan.items).toEqual([]);
    expect(plan.rejected).toHaveLength(1);
    expect(plan.rejected[0].ref).toBe('S1');
    expect(plan.rejected[0].reason).toContain('precios distintos');
    expect(plan.rejected[0].reason).toContain('MLA1: 1000');
  });

  it('ignores closed listings of a SKU, and rejects a closed MLA', async () => {
    const service = buildService(
      [
        item('MLA1', 1000),
        item('MLA2', 1200, { status: 'closed' }),
        item('MLA3', 500, { status: 'closed' }),
      ],
      { S1: ['MLA1', 'MLA2'] },
    );

    const plan = await service.plan({
      mode: 'final',
      prices: [
        { sku: 'S1', price: 1100 },
        { meli_item_id: 'MLA3', price: 600 },
      ],
    });

    expect(plan.items.map((i) => i.meli_item_id)).toEqual(['MLA1']);
    expect(plan.rejected).toEqual([
      { ref: 'MLA3', reason: 'la publicación está cerrada' },
    ]);
  });

  it('rejects unknown, foreign and malformed MLAs, and SKUs with no listings', async () => {
    const service = buildService([item('MLA1', 1000)]);

    const plan = await service.plan({
      mode: 'percent',
      percent: 5,
      meli_item_ids: ['MLA999', 'cualquiera'],
      skus: ['NADA'],
    });

    expect(plan.items).toEqual([]);
    expect(plan.rejected.map((r) => r.ref).sort()).toEqual([
      'MLA999',
      'NADA',
      'cualquiera',
    ]);
  });

  it('keeps listings whose price would not change out of the batch', async () => {
    const service = buildService([item('MLA1', 1000), item('MLA2', 2000)]);

    const plan = await service.plan({
      mode: 'final',
      prices: [
        { meli_item_id: 'MLA1', price: 1000 },
        { meli_item_id: 'MLA2', price: 2100 },
      ],
    });

    expect(plan.unchanged).toEqual(['MLA1']);
    expect(plan.items.map((i) => i.meli_item_id)).toEqual(['MLA2']);
  });

  it('rejects an MLA asked twice with different prices (directly and through its SKU)', async () => {
    const service = buildService([item('MLA1', 1000)], { S1: ['MLA1'] });

    const plan = await service.plan({
      mode: 'final',
      prices: [
        { meli_item_id: 'MLA1', price: 1100 },
        { sku: 'S1', price: 1200 },
      ],
    });

    expect(plan.items).toEqual([]);
    expect(plan.rejected).toEqual([
      { ref: 'MLA1', reason: 'se pidió más de una vez con precios distintos' },
    ]);
  });

  it('refuses an entry with both mla and sku', async () => {
    const service = buildService([]);

    await expect(
      service.plan({
        mode: 'final',
        prices: [{ meli_item_id: 'MLA1', sku: 'S1', price: 1 }],
      }),
    ).rejects.toBeInstanceOf(PriceChangeInputError);
  });

  it('refuses more than 500 MLAs in one batch', async () => {
    const service = buildService([]);
    const ids = Array.from({ length: 501 }, (_, i) => `MLA${i + 1}`);

    await expect(
      service.plan({
        mode: 'percent',
        percent: 5,
        meli_item_ids: ids,
        skus: [],
      }),
    ).rejects.toThrow('máximo por lote es 500');
  });
});

describe('PriceChangePlanService.lookup', () => {
  it('returns found items and the refs that matched nothing', async () => {
    const service = buildService([item('MLA1', 1000), item('MLA2', 2000)], {
      S1: ['MLA2'],
    });

    const result = await service.lookup({
      meli_item_ids: ['MLA1', 'MLA9'],
      skus: ['S1', 'NADA'],
    });

    expect(result.items.map((i) => i.meli_item_id).sort()).toEqual([
      'MLA1',
      'MLA2',
    ]);
    expect(result.not_found.sort()).toEqual(['MLA9', 'NADA']);
  });
});
