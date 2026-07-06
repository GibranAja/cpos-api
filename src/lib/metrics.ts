import type { Request, Response, NextFunction } from 'express';
import { monitorEventLoopDelay } from 'node:perf_hooks';

const eld = monitorEventLoopDelay({ resolution: 20 });
eld.enable();

let totalRequests = 0;
const byStatusClass: Record<string, number> = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };
const latencies: number[] = []; // ring buffer of recent request durations (ms)
const MAX_SAMPLES = 1000;

export function metricsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    totalRequests += 1;
    const cls = `${Math.floor(res.statusCode / 100)}xx`;
    if (cls in byStatusClass) byStatusClass[cls] = (byStatusClass[cls] ?? 0) + 1;
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    latencies.push(ms);
    if (latencies.length > MAX_SAMPLES) latencies.shift();
  });
  next();
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx]! * 100) / 100;
}

export function getMetrics() {
  const sorted = [...latencies].sort((a, b) => a - b);
  return {
    totalRequests,
    byStatusClass,
    latencyMs: { p50: percentile(sorted, 50), p95: percentile(sorted, 95), p99: percentile(sorted, 99) },
    eventLoopDelayMs: { mean: Math.round((eld.mean / 1e6) * 100) / 100, p99: Math.round((eld.percentile(99) / 1e6) * 100) / 100 },
    memoryMB: Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10,
    uptimeSec: Math.round(process.uptime()),
  };
}
