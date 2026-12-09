import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Job, JobState, Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import {
  PriceChangeItemResult,
  PriceChangeJobData,
  PriceChangeJobProgress,
  PriceChangePlan,
} from 'src/core/entitis/mercadolibre/prices/PriceChange';

// Keys live under bull:meli-price-changes:* in the shared Redis.
export const PRICE_CHANGES_QUEUE = 'meli-price-changes';
const KEEP_SECONDS = 7 * 24 * 60 * 60;

export interface PriceChangeBatchSummary {
  lote_id: string;
  estado: string;
  creado: string;
  total: number;
  procesados: number;
  /** ML has the new price loaded. */
  aplicados: number;
  /** ML answered 200 but kept another price. */
  no_aplicados: number;
  fallidos: number;
}

export interface PriceChangeBatchDetail extends PriceChangeBatchSummary {
  /** Problems first (failed, then not applied), then applied ones. */
  detalle: PriceChangeItemResult[];
  detalle_truncado: boolean;
}

const STATE_NAMES: Partial<Record<JobState | 'unknown', string>> = {
  waiting: 'en_cola',
  'waiting-children': 'en_cola',
  prioritized: 'en_cola',
  delayed: 'en_cola',
  active: 'procesando',
  completed: 'terminado',
  failed: 'fallo',
};

function resultsOf(job: Job<PriceChangeJobData>): PriceChangeItemResult[] {
  const done = job.returnvalue as PriceChangeJobProgress | undefined;
  if (done?.results) return done.results;
  const progress = job.progress as PriceChangeJobProgress | number;
  return typeof progress === 'object' && progress?.results
    ? progress.results
    : [];
}

function problemRank(result: PriceChangeItemResult): number {
  if (!result.ok) return 0;
  return result.changed ? 2 : 1;
}

@Injectable()
export class PriceChangeQueueService {
  constructor(
    @InjectQueue(PRICE_CHANGES_QUEUE)
    private readonly queue: Queue<PriceChangeJobData>,
  ) {}

  async enqueue(plan: PriceChangePlan): Promise<string> {
    const id = randomUUID();
    await this.queue.add(
      'cambio-precios',
      {
        items: plan.items.map((item) => ({
          meli_item_id: item.meli_item_id,
          sku: item.sku,
          previous_price: item.current_price,
          new_price: item.new_price,
        })),
        requested_at: new Date().toISOString(),
        source: 'mcp',
      },
      {
        jobId: id,
        // Each ML call already retries 429/5xx; re-running a whole batch
        // would only repeat the same final prices, so one attempt is enough.
        attempts: 1,
        removeOnComplete: { age: KEEP_SECONDS },
        removeOnFail: { age: KEEP_SECONDS },
      },
    );
    return id;
  }

  async getBatch(
    id: string,
    maxDetail: number,
  ): Promise<PriceChangeBatchDetail | null> {
    const job = await this.queue.getJob(id);
    if (!job) return null;

    const summary = await this.summarize(job);
    const detail = [...resultsOf(job)].sort(
      (a, b) => problemRank(a) - problemRank(b),
    );
    return {
      ...summary,
      detalle: detail.slice(0, maxDetail),
      detalle_truncado: detail.length > maxDetail,
    };
  }

  async listRecent(limit: number): Promise<PriceChangeBatchSummary[]> {
    const jobs = await this.queue.getJobs(
      ['active', 'waiting', 'delayed', 'completed', 'failed'],
      0,
      limit - 1,
      false,
    );
    const latest = jobs
      .filter((job): job is Job<PriceChangeJobData> => Boolean(job))
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, limit);
    return Promise.all(latest.map((job) => this.summarize(job)));
  }

  private async summarize(
    job: Job<PriceChangeJobData>,
  ): Promise<PriceChangeBatchSummary> {
    const state = await job.getState();
    const results = resultsOf(job);
    return {
      lote_id: String(job.id),
      estado: STATE_NAMES[state] ?? state,
      creado: new Date(job.timestamp).toISOString(),
      total: job.data.items.length,
      procesados: results.length,
      aplicados: results.filter((r) => r.ok && r.changed).length,
      no_aplicados: results.filter((r) => r.ok && !r.changed).length,
      fallidos: results.filter((r) => !r.ok).length,
    };
  }
}
