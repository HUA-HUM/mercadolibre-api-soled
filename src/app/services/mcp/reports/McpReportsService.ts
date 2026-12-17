import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { type Job, type Queue, QueueEvents } from 'bullmq';
import { createHash } from 'node:crypto';
import { buildRedisConnection } from 'src/app/modules/prices/redisConnection';

// Keys under bull:meli-mcp-reports:* in the shared Redis.
export const MCP_REPORTS_QUEUE = 'meli-mcp-reports';
/** How long a tool waits for a report before answering "still working". */
const INLINE_WAIT_MS = 25_000;
const KEEP_SECONDS = 7 * 24 * 60 * 60;

export type ReportKind =
  | 'charges'
  | 'sales_summary'
  | 'sales_breakdown'
  | 'stale_listings'
  | 'performance';

export interface ReportJobData {
  kind: ReportKind;
  params: Record<string, unknown>;
}

export interface ReportProgress {
  step: string;
  done?: number;
  total?: number;
}

export type ReportAnswer<T> =
  | { status: 'listo'; calculated_at: string; result: T }
  | { status: 'calculando'; progress: ReportProgress; hint: string };

export class ReportFailedError extends Error {}

/**
 * Reports too slow for one ML round trip (billing pages, one shipment per
 * order, scanning every listing) run as BullMQ jobs, one at a time. The same
 * parameters reuse the same job, and its result is kept for `ttlSeconds`.
 */
@Injectable()
export class McpReportsService implements OnModuleInit, OnModuleDestroy {
  private events!: QueueEvents;

  constructor(
    @InjectQueue(MCP_REPORTS_QUEUE)
    private readonly queue: Queue<ReportJobData>,
  ) {}

  onModuleInit(): void {
    this.events = new QueueEvents(MCP_REPORTS_QUEUE, {
      connection: buildRedisConnection(),
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.events?.close();
  }

  async run<T>(
    kind: ReportKind,
    params: Record<string, unknown>,
    ttlSeconds: number,
  ): Promise<ReportAnswer<T>> {
    const jobId = `${kind}-${createHash('sha1').update(JSON.stringify(params)).digest('hex').slice(0, 20)}`;
    let job = await this.queue.getJob(jobId);

    if (job) {
      const state = await job.getState();
      if (
        state === 'completed' &&
        job.finishedOn &&
        job.finishedOn + ttlSeconds * 1000 > Date.now()
      ) {
        return this.ready<T>(job);
      }
      if (state === 'failed') {
        const reason = job.failedReason;
        await job.remove();
        throw new ReportFailedError(reason || 'El reporte falló.');
      }
      if (state === 'completed') {
        await job.remove();
        job = undefined;
      }
    }

    job ??= await this.queue.add(
      kind,
      { kind, params },
      {
        jobId,
        attempts: 1,
        removeOnComplete: { age: KEEP_SECONDS },
        removeOnFail: { age: 60 * 60 },
      },
    );

    let timer: NodeJS.Timeout | undefined;
    const finished = await Promise.race([
      job.waitUntilFinished(this.events).then(
        () => true,
        () => true,
      ),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), INLINE_WAIT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    const fresh = await this.queue.getJob(jobId);
    if (finished && fresh) {
      if ((await fresh.getState()) === 'completed') return this.ready<T>(fresh);
      const reason = fresh.failedReason;
      await fresh.remove();
      throw new ReportFailedError(reason || 'El reporte falló.');
    }
    return {
      status: 'calculando',
      // BullMQ reports 0 until the job sets its own progress: still queued.
      progress:
        typeof fresh?.progress === 'object'
          ? (fresh.progress as ReportProgress)
          : { step: 'en cola' },
      hint: 'Sigue calculándose en segundo plano. Volvé a llamar esta herramienta con los mismos parámetros en un minuto.',
    };
  }

  private ready<T>(job: Job<ReportJobData>): ReportAnswer<T> {
    return {
      status: 'listo',
      calculated_at: new Date(job.finishedOn ?? Date.now()).toISOString(),
      result: job.returnvalue as T,
    };
  }
}
