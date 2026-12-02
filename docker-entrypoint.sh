#!/bin/sh
set -e

echo "RevOps OS — Starting..."

# Run database migrations if DATABASE_URL is set
if [ -n "$DATABASE_URL" ]; then
  echo "Running database migrations..."
  npx drizzle-kit migrate 2>&1 || {
    echo "ERROR: Database migration failed. Aborting startup."
    exit 1
  }
  echo "Migrations complete."
else
  echo "WARNING: DATABASE_URL not set — skipping migrations."
fi

echo "Starting application..."
exec "$@"
