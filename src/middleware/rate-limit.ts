import type { Request, Response, NextFunction } from 'express';

/**
 * Simple in-memory fixed-window rate limiter (Redis-backed in a later phase).
 * Keyed by a caller-supplied function; on limit → 429 + Retry-After.
 */
interface Bucket {
  count: number;
  resetAt: number;
}

export function rateLimit(opts: { windowMs: number; max: number; keyFn: (req: Request) => string }) {
  const buckets = new Map<string, Bucket>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const key = opts.keyFn(req);
    const now = Date.now();
    let b = buckets.get(key);
    if (!b || b.resetAt <= now) {
      b = { count: 0, resetAt: now + opts.windowMs };
      buckets.set(key, b);
    }
    b.count += 1;
    if (b.count > opts.max) {
      const retryAfter = Math.ceil((b.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        error: { code: 'RATE_LIMITED', message: 'Too many requests, please slow down', details: { retryAfter } },
      });
      return;
    }
    next();
  };
}
