import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { MeliReadService } from '../MeliReadService';
import {
  MCP_REPORTS_QUEUE,
  type ReportJobData,
  type ReportProgress,
} from './McpReportsService';
import { buildChargesReport } from './charges';
import type { Period } from './period';
import {
  type SalesDimension,
  buildSalesBreakdown,
  buildStaleListings,
} from './salesReports';
import { buildPerformanceSummary, buildSalesSummary } from './summaryReports';

/** One report at a time: they all read ML hard and share its rate limit. */
@Processor(MCP_REPORTS_QUEUE, { concurrency: 1 })
export class McpReportsProcessor extends WorkerHost {
  constructor(private readonly meli: MeliReadService) {
    super();
  }

  async process(job: Job<ReportJobData>): Promise<unknown> {
    const progress = (p: ReportProgress) => job.updateProgress(p);
    const params = job.data.params;
    switch (job.data.kind) {
      case 'charges':
        return buildChargesReport(
          this.meli,
          params.period_key as string,
          progress,
        );
      case 'sales_breakdown':
        return buildSalesBreakdown(
          this.meli,
          {
            period: params.period as Period,
            dimension: params.dimension as SalesDimension,
            item_id: params.item_id as string | undefined,
          },
          progress,
        );
      case 'sales_summary':
        return buildSalesSummary(
          this.meli,
          {
            period: params.period as Period,
            group_by: params.group_by as 'day' | 'week' | 'month',
          },
          progress,
        );
      case 'stale_listings':
        return buildStaleListings(this.meli, params.days as number, progress);
      case 'performance':
        return buildPerformanceSummary(this.meli, progress);
    }
  }
}
