import { Injectable, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { buildRedisConnection } from 'src/app/modules/prices/redisConnection';

const PREFIX = 'meli-mcp:';

export interface IMcpStore {
  /** JSON value that expires: previews waiting for confirmation. */
  set(key: string, value: unknown, ttlSeconds: number): Promise<void>;
  get<T>(key: string): Promise<T | null>;
  /** Read and delete in one step, so a preview can be confirmed only once. */
  take<T>(key: string): Promise<T | null>;
  /** Permanent JSON fields in one hash: SKU costs. */
  hset(hash: string, values: Record<string, unknown>): Promise<void>;
  hget<T>(hash: string, fields: string[]): Promise<(T | null)[]>;
  hlen(hash: string): Promise<number>;
  /** Newest first, keeping at most `max` entries: edit history. */
  push(list: string, value: string, max: number): Promise<void>;
  range(list: string, count: number): Promise<string[]>;
}

@Injectable()
export class RedisMcpStore implements IMcpStore, OnModuleDestroy {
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
    const raw = await this.redis.get(PREFIX + key);
    return raw === null ? null : (JSON.parse(raw) as T);
  }

  async take<T>(key: string): Promise<T | null> {
    const raw = await this.redis.getdel(PREFIX + key);
    return raw === null ? null : (JSON.parse(raw) as T);
  }

  async hset(hash: string, values: Record<string, unknown>): Promise<void> {
    const encoded: Record<string, string> = {};
    for (const [field, value] of Object.entries(values)) {
      encoded[field] = JSON.stringify(value);
    }
    if (Object.keys(encoded).length)
      await this.redis.hset(PREFIX + hash, encoded);
  }

  async hget<T>(hash: string, fields: string[]): Promise<(T | null)[]> {
    if (fields.length === 0) return [];
    const raw = await this.redis.hmget(PREFIX + hash, ...fields);
    return raw.map((value) =>
      value === null ? null : (JSON.parse(value) as T),
    );
  }

  async hlen(hash: string): Promise<number> {
    return this.redis.hlen(PREFIX + hash);
  }

  async push(list: string, value: string, max: number): Promise<void> {
    await this.redis
      .multi()
      .lpush(PREFIX + list, value)
      .ltrim(PREFIX + list, 0, max - 1)
      .exec();
  }

  async range(list: string, count: number): Promise<string[]> {
    return this.redis.lrange(PREFIX + list, 0, count - 1);
  }
}
