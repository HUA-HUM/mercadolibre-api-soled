import { Injectable, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { buildRedisConnection } from 'src/app/modules/prices/redisConnection';

const PREFIX = 'meli-mcp-oauth:';

export interface IMcpOAuthStore {
  set(key: string, value: unknown, ttlSeconds: number): Promise<void>;
  get<T>(key: string): Promise<T | null>;
  /** Reads and deletes in one step, so a value can only be used once. */
  take<T>(key: string): Promise<T | null>;
  delete(key: string): Promise<void>;
  /** Adds 1 to a counter that resets `ttlSeconds` after its first hit. */
  increment(key: string, ttlSeconds: number): Promise<number>;
}

@Injectable()
export class RedisMcpOAuthStore implements IMcpOAuthStore, OnModuleDestroy {
  // Unlike BullMQ's connection, a login must fail fast when Redis is down.
  private readonly redis = new Redis({
    ...buildRedisConnection(),
    maxRetriesPerRequest: 2,
  });

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit();
  }

  async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    await this.redis.set(PREFIX + key, JSON.stringify(value), 'EX', ttlSeconds);
  }

  async get<T>(key: string): Promise<T | null> {
    return this.parse<T>(await this.redis.get(PREFIX + key));
  }

  async take<T>(key: string): Promise<T | null> {
    return this.parse<T>(await this.redis.getdel(PREFIX + key));
  }

  async delete(key: string): Promise<void> {
    await this.redis.del(PREFIX + key);
  }

  async increment(key: string, ttlSeconds: number): Promise<number> {
    const results = await this.redis
      .multi()
      .set(PREFIX + key, 0, 'EX', ttlSeconds, 'NX')
      .incr(PREFIX + key)
      .exec();
    return Number(results?.[1]?.[1]);
  }

  private parse<T>(raw: string | null): T | null {
    return raw === null ? null : (JSON.parse(raw) as T);
  }
}
