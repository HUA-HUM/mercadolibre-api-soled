import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { PRICE_CHANGES_QUEUE } from 'src/app/services/prices/PriceChangeQueueService';
import type { IMeliItemPublishRepository } from 'src/core/adapters/repositories/mercadolibre/items/IMeliItemPublishRepository';
import { MeliApiException } from 'src/core/drivers/repositories/mercadolibre/http/error/MeliApiException';
import { buildUpdateOutcome } from 'src/core/drivers/repositories/mercadolibre/items/mapper/MeliItemUpdateOutcome';
import {
  PriceChangeItemResult,
  PriceChangeJobData,
  PriceChangeJobItem,
  PriceChangeJobProgress,
} from 'src/core/entitis/mercadolibre/prices/PriceChange';

// Same parallelism as POST /meli/items/bulk-update; batches run one at a time
// so two big batches never double the load on ML.
const ITEMS_IN_PARALLEL = 5;

@Processor(PRICE_CHANGES_QUEUE, { concurrency: 1 })
export class PriceChangesProcessor extends WorkerHost {
  private readonly logger = new Logger(PriceChangesProcessor.name);

  constructor(
    @Inject('IMeliItemPublishRepository')
    private readonly repo: IMeliItemPublishRepository,
  ) {
    super();
  }

  async process(job: Job<PriceChangeJobData>): Promise<PriceChangeJobProgress> {
    const { items } = job.data;
    const results: PriceChangeItemResult[] = [];

    for (let index = 0; index < items.length; index += ITEMS_IN_PARALLEL) {
      const chunk = items.slice(index, index + ITEMS_IN_PARALLEL);
      results.push(
        ...(await Promise.all(chunk.map((item) => this.apply(item)))),
      );
      await job.updateProgress({
        processed: results.length,
        total: items.length,
        results,
      } satisfies PriceChangeJobProgress);
    }

    const applied = results.filter((r) => r.ok && r.changed).length;
    this.logger.log(
      `Lote ${job.id}: ${applied}/${items.length} aplicados, ${results.filter((r) => !r.ok).length} fallidos`,
    );
    return { processed: results.length, total: items.length, results };
  }

  private async apply(
    item: PriceChangeJobItem,
  ): Promise<PriceChangeItemResult> {
    const base = {
      meli_item_id: item.meli_item_id,
      previous_price: item.previous_price,
      requested_price: item.new_price,
    };
    try {
      const snapshot = await this.repo.update(item.meli_item_id, {
        price: item.new_price,
      });
      const outcome = buildUpdateOutcome(
        item.meli_item_id,
        { price: item.new_price },
        snapshot,
      );
      return {
        ...base,
        ok: true,
        changed: outcome.changed,
        applied_price: outcome.applied.price ?? null,
        status: outcome.status,
      };
    } catch (error) {
      if (error instanceof MeliApiException) {
        const body = error.getResponse() as {
          status?: number;
          code?: string;
          message?: string;
        };
        return {
          ...base,
          ok: false,
          error: {
            status: body.status,
            code: body.code,
            message: body.message ?? 'MercadoLibre rechazó el cambio',
          },
        };
      }
      this.logger.error(
        `Lote, ${item.meli_item_id}: ${(error as Error)?.message ?? String(error)}`,
      );
      return { ...base, ok: false, error: { message: 'Error inesperado' } };
    }
  }
}
