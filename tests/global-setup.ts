import { execSync } from 'node:child_process';

const TEST_DB_URL = 'postgresql://postgres:postgres@localhost:5433/kasircia_test?schema=public';

/**
 * Global setup for integration tests: ensure a dedicated test database exists,
 * then reset schema + seed once. Runs against the Docker Postgres on :5433.
 */
export default async function setup(): Promise<void> {
  // Create the test database if missing (ignore "already exists").
  try {
    execSync('docker exec kasircia-postgres psql -U postgres -c "CREATE DATABASE kasircia_test"', { stdio: 'ignore' });
  } catch {
    /* already exists */
  }

  const env = { ...process.env, DATABASE_URL: TEST_DB_URL };
  execSync('npx prisma migrate reset --force --skip-generate', { stdio: 'inherit', env });
}
