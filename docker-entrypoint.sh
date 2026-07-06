#!/bin/sh
set -e

# Run pending migrations as a release step (never auto-generates schema drift).
echo "[entrypoint] applying database migrations..."
npx prisma migrate deploy

# Optional one-time seed (set SEED_ON_START=true on first deploy only).
if [ "$SEED_ON_START" = "true" ]; then
  echo "[entrypoint] seeding database..."
  node dist/prisma/seed.js || echo "[entrypoint] seed skipped/failed (continuing)"
fi

echo "[entrypoint] starting: $*"
exec "$@"
