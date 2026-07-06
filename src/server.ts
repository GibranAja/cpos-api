import { createApp } from './app';
import { env } from './config/env';
import { logger } from './lib/logger';
import { prisma } from './lib/prisma';
import { redis } from './lib/redis';

const app = createApp();

const server = app.listen(env.PORT, () => {
  logger.info(`kasircia-api listening on :${env.PORT} (${env.APP_ENV})`);
});

async function shutdown(signal: string) {
  logger.info(`${signal} received, shutting down…`);
  server.close(async () => {
    await prisma.$disconnect();
    if (redis) await redis.quit().catch(() => undefined);
    process.exit(0);
  });
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
