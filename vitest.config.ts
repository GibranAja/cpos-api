import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/global-setup.ts'],
    // Integration tests share one seeded DB + cached tokens; run everything in a
    // single non-isolated thread so module singletons (app, prisma, token cache)
    // persist across files and stay serial.
    pool: 'threads',
    poolOptions: { threads: { singleThread: true } },
    isolate: false,
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 20000,
    hookTimeout: 30000,
    env: {
      APP_ENV: 'test',
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5433/kasircia_test?schema=public',
      JWT_ACCESS_SECRET: 'test-access-secret-1234',
      JWT_REFRESH_SECRET: 'test-refresh-secret-1234',
      JWT_ACCESS_TTL: '900',
      JWT_REFRESH_TTL: '1209600',
      CORS_ORIGINS: '',
    },
  },
});
