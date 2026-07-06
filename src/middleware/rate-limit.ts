import type { Request, Response, NextFunction } from 'express';
import { redis, redisAvailable } from '../lib/redis';

/**
 * Fixed-window rate limiter. Uses Redis (cross-worker/instance) when available,
 * otherwise a process-local Map. On limit → 429 + Retry-After.
 */
interface Bucket {
  count: number;
  resetAt: number;
}

export function rateLimit(opts: { windowMs: number; max: number; keyFn: (req: Request) => string; prefix?: string }) {
  const buckets = new Map<string, Bucket>();
  const prefix = opts.prefix ?? 'rl';

  return (req: Request, res: Response, next: NextFunction): void => {
    const key = opts.keyFn(req);
    const now = Date.now();

    const reject = (retryAfterSec: number) => {
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: { code: 'RATE_LIMITED', message: 'Too many requests, please slow down', details: { retryAfter: retryAfterSec } },
      });
    };

    if (redisAvailable() && redis) {
      const rkey = `${prefix}:${key}`;
      const windowSec = Math.ceil(opts.windowMs / 1000);
      redis
        .multi()
        .incr(rkey)
        .expire(rkey, windowSec, 'NX')
        .exec()
        .then((results) => {
          const count = Number((results?.[0]?.[1] as number | undefined) ?? 1);
          if (count > opts.max) {
            redis!.ttl(rkey).then((ttl) => reject(ttl > 0 ? ttl : windowSec)).catch(() => reject(windowSec));
            return;
          }
          next();
        })
        .catch(() => next()); // fail-open on Redis hiccup
      return;
    }

    // In-memory fallback
    let b = buckets.get(key);
    if (!b || b.resetAt <= now) {
      b = { count: 0, resetAt: now + opts.windowMs };
      buckets.set(key, b);
    }
    b.count += 1;
    if (b.count > opts.max) {
      reject(Math.ceil((b.resetAt - now) / 1000));
      return;
    }
    next();
  };
}
