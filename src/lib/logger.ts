import pino from 'pino';
import { env } from '../config/env';

// Use pino-pretty only in dev AND only if it's actually installed (it's a
// devDependency, pruned from the production image) — never hard-fail on it.
function prettyTransport(): pino.TransportSingleOptions | undefined {
  if (env.isProd) return undefined;
  try {
    require.resolve('pino-pretty');
    return { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:HH:MM:ss' } };
  } catch {
    return undefined;
  }
}

export const logger = pino({
  level: env.isProd ? 'info' : 'debug',
  base: undefined,
  transport: prettyTransport(),
});
