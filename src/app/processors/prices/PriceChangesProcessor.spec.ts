import type { Job } from 'bullmq';
import type { IMeliItemPublishRepository } from 'src/core/adapters/repositories/mercadolibre/items/IMeliItemPublishRepository';
import { MeliApiException } from 'src/core/drivers/repositories/mercadolibre/http/error/MeliApiException';
import { PriceChangeJobData } from 'src/core/entitis/mercadolibre/prices/PriceChange';
import { PriceChangesProcessor } from './PriceChangesProcessor';

function jobWith(items: PriceChangeJobData['items']) {
  const updateProgress = jest.fn().mockResolvedValue(undefined);
  const job = {
    id: 'L1',
    data: { items, requested_at: '2026-12-09T00:00:00Z', source: 'mcp' },
    updateProgress,
  } as unknown as Job<PriceChangeJobData>;
  return { job, updateProgress };
}

describe('PriceChangesProcessor', () => {
  it('sends only the price and records applied, not applied and failed items', async () => {
    const update = jest.fn((id: string, payload: { price: number }) => {
      if (id === 'MLA_OK') {
        return Promise.resolve({
          status: 'active',
          sub_status: [],
          price: payload.price,
        });
      }
      if (id === 'MLA_IGNORED') {
        return Promise.resolve({
          status: 'active',
          sub_status: [],
          price: 999,
        });
      }
      return Promise.reject(
        MeliApiException.fromMeliError(
          400,
          'item.price.invalid',
          'precio inválido',
        ),
      );
    });
    const processor = new PriceChangesProcessor({
      update,
    } as unknown as IMeliItemPublishRepository);
    const { job, updateProgress } = jobWith([
      {
        meli_item_id: 'MLA_OK',
        sku: null,
        previous_price: 100,
        new_price: 110,
      },
      {
        meli_item_id: 'MLA_IGNORED',
        sku: null,
        previous_price: 100,
        new_price: 110,
      },
      {
        meli_item_id: 'MLA_BAD',
        sku: null,
        previous_price: 100,
        new_price: 110,
      },
    ]);

    const result = await processor.process(job);

    expect(update).toHaveBeenCalledWith('MLA_OK', { price: 110 });
    expect(result.processed).toBe(3);
    expect(result.results).toEqual([
      {
        meli_item_id: 'MLA_OK',
        previous_price: 100,
        requested_price: 110,
        ok: true,
        changed: true,
        applied_price: 110,
        status: 'active',
      },
      {
        meli_item_id: 'MLA_IGNORED',
        previous_price: 100,
        requested_price: 110,
        ok: true,
        changed: false,
        applied_price: 999,
        status: 'active',
      },
      {
        meli_item_id: 'MLA_BAD',
        previous_price: 100,
        requested_price: 110,
        ok: false,
        error: {
          status: 400,
          code: 'item.price.invalid',
          message: 'precio inválido',
        },
      },
    ]);
    expect(updateProgress).toHaveBeenCalledWith(
      expect.objectContaining({ processed: 3, total: 3 }),
    );
  });

  it('reports progress after every group of 5', async () => {
    const update = jest.fn((_id: string, payload: { price: number }) =>
      Promise.resolve({
        status: 'active',
        sub_status: [],
        price: payload.price,
      }),
    );
    const processor = new PriceChangesProcessor({
      update,
    } as unknown as IMeliItemPublishRepository);
    const items = Array.from({ length: 12 }, (_, i) => ({
      meli_item_id: `MLA${i}`,
      sku: null,
      previous_price: 100,
      new_price: 101,
    }));
    const { job, updateProgress } = jobWith(items);

    await processor.process(job);

    expect(
      updateProgress.mock.calls.map(
        ([p]) => (p as { processed: number }).processed,
      ),
    ).toEqual([5, 10, 12]);
  });
});
