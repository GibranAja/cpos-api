import { redis, redisAvailable } from './redis';

/**
 * Small JSON cache with a Redis backend when available, else a process-local
 * Map with TTL. Used for reports (§5) — cross-worker when Redis is present.
 */
const mem = new Map<string, { at: number; ttlMs: number; value: unknown }>();

export async function cacheGet<T>(key: string): Promise<T | null> {
  if (redisAvailable() && redis) {
    const raw = await redis.get(key).catch(() => null);
    return raw ? (JSON.parse(raw) as T) : null;
  }
  const hit = mem.get(key);
  if (hit && Date.now() - hit.at < hit.ttlMs) return hit.value as T;
  if (hit) mem.delete(key);
  return null;
}

export async function cacheSet(key: string, value: unknown, ttlSec: number): Promise<void> {
  if (redisAvailable() && redis) {
    await redis.set(key, JSON.stringify(value), 'EX', ttlSec).catch(() => undefined);
    return;
  }
  mem.set(key, { at: Date.now(), ttlMs: ttlSec * 1000, value });
}

export async function cached<T>(key: string, ttlSec: number, fn: () => Promise<T>): Promise<T> {
  const hit = await cacheGet<T>(key);
  if (hit !== null) return hit;
  const value = await fn();
  await cacheSet(key, value, ttlSec);
  return value;
}
