#!/bin/sh
# ==============================================================================
# RevOps OS — Database Migration Script
# ==============================================================================
# Usage:
#   ./scripts/migrate.sh                    # Run pending migrations
#   DATABASE_URL=... ./scripts/migrate.sh   # Run with specific DB
# ==============================================================================

set -e

if [ -z "$DATABASE_URL" ]; then
  echo "ERROR: DATABASE_URL is not set."
  echo "Set it in your .env file or pass it directly:"
  echo "  DATABASE_URL=postgresql://... ./scripts/migrate.sh"
  exit 1
fi

echo "Running database migrations..."
echo "Target: ${DATABASE_URL%%@*}@***"

npx drizzle-kit migrate 2>&1

echo "Migrations complete."
