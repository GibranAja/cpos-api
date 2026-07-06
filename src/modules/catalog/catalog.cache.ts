/**
 * In-memory catalog cache keyed by outletId (Redis-backed in a later phase).
 * The `version` bumps on any catalog mutation so the ETag changes and clients
 * re-fetch. Kept process-local for v1 (single instance / PM2 sticky not required
 * because the payload is cheap to rebuild).
 */
interface CatalogEntry {
  version: number;
  etag: string;
  payload: unknown;
  builtAt: number;
}

const cache = new Map<string, CatalogEntry>();
const versions = new Map<string, number>();

export function getCatalogVersion(outletId: string): number {
  return versions.get(outletId) ?? 1;
}

export function invalidateCatalog(outletId: string): void {
  versions.set(outletId, getCatalogVersion(outletId) + 1);
  cache.delete(outletId);
}

export function getCachedCatalog(outletId: string): CatalogEntry | undefined {
  return cache.get(outletId);
}

export function setCachedCatalog(outletId: string, entry: CatalogEntry): void {
  cache.set(outletId, entry);
}
