import Redis from 'ioredis';
import { env } from '../config/env';
import { logger } from './logger';

/**
 * Optional Redis connection. Enabled only when REDIS_URL is set and we're not
 * running tests. Everything that uses Redis has an in-memory fallback, so the
 * API works with or without it (single instance vs. horizontally scaled).
 */
let client: Redis | null = null;

if (env.REDIS_URL && !env.isTest) {
  client = new Redis(env.REDIS_URL, {
    lazyConnect: false,
    maxRetriesPerRequest: 2,
    enableOfflineQueue: false,
  });
  client.on('error', (err) => logger.warn({ err: err.message }, 'redis error'));
  client.on('connect', () => logger.info('redis connected'));
}

export const redis = client;
export const redisAvailable = (): boolean => client !== null && client.status === 'ready';
