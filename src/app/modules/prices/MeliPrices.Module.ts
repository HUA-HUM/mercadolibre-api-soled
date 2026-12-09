import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { McpController } from 'src/app/controllers/mcp/Mcp.Controller';
import { PriceChangesProcessor } from 'src/app/processors/prices/PriceChangesProcessor';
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
  ],
  controllers: [McpController],
  providers: [
    PriceChangePlanService,
    PriceChangeQueueService,
    PriceChangesProcessor,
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
