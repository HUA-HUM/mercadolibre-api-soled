import type { RedisOptions } from 'ioredis';

export function isRedisConfigured(): boolean {
  return Boolean(process.env.REDIS_URL || process.env.REDIS_HOST);
}

/** Same env contract as products.api: REDIS_URL, or REDIS_HOST/PORT/USERNAME/PASSWORD/TLS. */
export function buildRedisConnection(): RedisOptions {
  const url = process.env.REDIS_URL;
  if (url) {
    const parsed = new URL(url);
    return {
      host: parsed.hostname,
      port: Number(parsed.port || 6379),
      username: decodeURIComponent(parsed.username || 'default'),
      password: parsed.password
        ? decodeURIComponent(parsed.password)
        : undefined,
      tls: parsed.protocol === 'rediss:' ? {} : undefined,
      maxRetriesPerRequest: null,
    };
  }

  const host = process.env.REDIS_HOST;
  if (!host) throw new Error('REDIS_HOST or REDIS_URL is not defined');

  return {
    host,
    port: Number(process.env.REDIS_PORT ?? 6379),
    username: process.env.REDIS_USERNAME,
    password: process.env.REDIS_PASSWORD,
    tls: process.env.REDIS_TLS === 'true' ? {} : undefined,
    maxRetriesPerRequest: null,
  };
}
