import { redis, redisAvailable } from '../../lib/redis';

/**
 * Catalog cache + version counter backed by Redis so it is **shared across all
 * PM2 cluster workers** (BUGFIX_PRD §BUG-API-1). Previously these were per-process
 * `Map`s: a mutation on worker A left workers B/C serving a stale catalog with a
 * stale ETag, so products deleted in the dashboard reappeared on mobile (which
 * reads `GET /catalog`, unlike the dashboard which reads the uncached `/products`).
 *
 * When Redis is unavailable we fall back to a process-local store, but callers
 * (catalog.routes) must NOT serve from a process cache in that mode — they rebuild
 * from the DB — so a Redis outage degrades to "slower but always correct".
 */
interface CatalogEntry {
  version: number;
  etag: string;
  payload: unknown;
  builtAt: number;
}

const VER_PREFIX = 'catalog:ver:';
const PAYLOAD_PREFIX = 'catalog:payload:';
const PAYLOAD_TTL_SEC = 60 * 60; // 1 hour

// Process-local fallback, only used when Redis is down.
const memVersions = new Map<string, number>();
const memCache = new Map<string, CatalogEntry>();

/**
 * Current catalog version for an outlet. Missing key ⇒ 1 (first build). The value
 * only ever grows via {@link invalidateCatalog}'s atomic INCR, so every worker
 * agrees on it. Correctness never depends on the number alone: the ETag also
 * hashes the payload, and invalidation always DELs the cached payload.
 */
export async function getCatalogVersion(outletId: string): Promise<number> {
  if (redisAvailable() && redis) {
    const raw = await redis.get(VER_PREFIX + outletId).catch(() => null);
    return raw ? Number(raw) : 1;
  }
  return memVersions.get(outletId) ?? 1;
}

/** Bump the version (atomic, cross-worker) and drop the cached payload. */
export async function invalidateCatalog(outletId: string): Promise<void> {
  if (redisAvailable() && redis) {
    await redis.incr(VER_PREFIX + outletId).catch(() => undefined);
    await redis.del(PAYLOAD_PREFIX + outletId).catch(() => undefined);
    return;
  }
  memVersions.set(outletId, (memVersions.get(outletId) ?? 1) + 1);
  memCache.delete(outletId);
}

export async function getCachedCatalog(outletId: string): Promise<CatalogEntry | undefined> {
  if (redisAvailable() && redis) {
    const raw = await redis.get(PAYLOAD_PREFIX + outletId).catch(() => null);
    if (!raw) return undefined;
    try {
      return JSON.parse(raw) as CatalogEntry;
    } catch {
      // Corrupt entry — treat as a miss so the route rebuilds from the DB.
      return undefined;
    }
  }
  return memCache.get(outletId);
}

export async function setCachedCatalog(outletId: string, entry: CatalogEntry): Promise<void> {
  if (redisAvailable() && redis) {
    await redis
      .set(PAYLOAD_PREFIX + outletId, JSON.stringify(entry), 'EX', PAYLOAD_TTL_SEC)
      .catch(() => undefined);
    return;
  }
  memCache.set(outletId, entry);
}
