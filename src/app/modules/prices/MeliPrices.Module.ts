import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { McpController } from 'src/app/controllers/mcp/Mcp.Controller';
import {
  McpOAuthController,
  McpOAuthMetadataController,
} from 'src/app/controllers/mcp-oauth/McpOAuth.Controller';
import { PriceChangesProcessor } from 'src/app/processors/prices/PriceChangesProcessor';
import { MeliReadService } from 'src/app/services/mcp/MeliReadService';
import { RedisMcpStore } from 'src/app/services/mcp/McpStore';
import { ListingEditService } from 'src/app/services/mcp/listings/ListingEditService';
import {
  MCP_REPORTS_QUEUE,
  McpReportsService,
} from 'src/app/services/mcp/reports/McpReportsService';
import { McpReportsProcessor } from 'src/app/services/mcp/reports/McpReportsProcessor';
import { McpOAuthService } from 'src/app/services/mcp-oauth/McpOAuthService';
import { RedisMcpOAuthStore } from 'src/app/services/mcp-oauth/McpOAuthStore';
import { readMcpOAuthConfig } from 'src/app/services/mcp-oauth/mcpOAuthConfig';
import { PriceChangePlanService } from 'src/app/services/prices/PriceChangePlanService';
import {
  PRICE_CHANGES_QUEUE,
  PriceChangeQueueService,
} from 'src/app/services/prices/PriceChangeQueueService';
import { MeliItemPublishRepository } from 'src/core/drivers/repositories/mercadolibre/items/MeliItemPublishRepository';
import { MeliItemPricesRepository } from 'src/core/drivers/repositories/mercadolibre/prices/MeliItemPricesRepository';
import { MeliHttpModule } from '../http/meli-http.module';
import { buildRedisConnection } from './redisConnection';

/** MCP for Claude to read and bulk-change prices, queued in Redis (BullMQ). */
@Module({
  imports: [
    MeliHttpModule,
    BullModule.forRootAsync({
      useFactory: () => ({ connection: buildRedisConnection() }),
    }),
    BullModule.registerQueue({ name: PRICE_CHANGES_QUEUE }),
    BullModule.registerQueue({ name: MCP_REPORTS_QUEUE }),
  ],
  controllers: [McpController, McpOAuthMetadataController, McpOAuthController],
  providers: [
    PriceChangePlanService,
    PriceChangeQueueService,
    PriceChangesProcessor,
    McpOAuthService,
    MeliReadService,
    McpReportsService,
    ListingEditService,
    McpReportsProcessor,
    { provide: 'IMcpStore', useClass: RedisMcpStore },
    {
      provide: 'McpOAuthConfig',
      useFactory: () => readMcpOAuthConfig(process.env),
    },
    { provide: 'IMcpOAuthStore', useClass: RedisMcpOAuthStore },
    {
      provide: 'IMeliItemPricesRepository',
      useClass: MeliItemPricesRepository,
    },
    {
      provide: 'IMeliItemPublishRepository',
      useClass: MeliItemPublishRepository,
    },
  ],
})
export class MeliPricesModule {}
