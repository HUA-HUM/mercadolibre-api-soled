import { Logger, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MeliHttpModule } from './http/meli-http.module';
import { GetProductsModule } from './products/get/GetProducts.Module';
import { MeliVisitsModule } from './metrics/products/visits/meli-visits.module';
import { GetMeliTokenModule } from './token/GetMeliToken.Module';
import { MeliOrdersModule } from './orders/MeliOrders.Module';
import { MeliCategoriesModule } from './categories/MeliCategories.Module';
import { GetProductsDetailModule } from './products/get/GetProductsDetail.Module';
import { MeliItemsPublishingModule } from './items/MeliItemsPublishing.Module';
import { MeliPricesModule } from './prices/MeliPrices.Module';
import { isRedisConfigured } from './prices/redisConnection';

// The MCP needs Redis for its queue. Without it the rest of the API still
// has to start, so the module is left out instead of crashing on boot.
const pricesMcp = isRedisConfigured() ? [MeliPricesModule] : [];
if (pricesMcp.length === 0) {
  new Logger('AppModule').warn(
    'MCP de precios apagado: falta REDIS_URL o REDIS_HOST',
  );
}

@Module({
  imports: [
    // 🌍 Env vars globales
    ConfigModule.forRoot({ isGlobal: true }),

    // 🌐 Infra MercadoLibre (HTTP + token válido)
    MeliHttpModule,

    // 📦 Endpoints públicos
    GetProductsModule,
    MeliVisitsModule,
    MeliOrdersModule,
    MeliCategoriesModule,
    GetProductsDetailModule,

    // 🔐 Endpoints internos
    GetMeliTokenModule,
    MeliItemsPublishingModule,

    // 🤖 MCP de precios (Claude) + cola en Redis
    ...pricesMcp,
  ],
})
export class AppModule {}
