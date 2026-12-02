import { NextResponse } from "next/server";
import { client } from "@/lib/db";
import { cache } from "@/lib/cache";

interface ServiceStatus {
  status: "healthy" | "degraded" | "unhealthy";
  latencyMs?: number;
  message?: string;
}

/**
 * GET /api/health
 *
 * Returns service health status for all dependencies.
 * No authentication required — must work for load balancers and monitoring.
 *
 * Returns:
 *   200 — healthy or degraded (app is running, some services may be down)
 *   503 — unhealthy (database is down, app cannot serve requests)
 */
export async function GET() {
  const services: Record<string, ServiceStatus> = {};

  // Check database
  const dbStart = Date.now();
  try {
    await client.unsafe("SELECT 1");
    services.database = {
      status: "healthy",
      latencyMs: Date.now() - dbStart,
    };
  } catch (err) {
    services.database = {
      status: "unhealthy",
      latencyMs: Date.now() - dbStart,
      message: err instanceof Error ? err.message : "Connection failed",
    };
  }

  // Check Redis cache
  const cacheStart = Date.now();
  try {
    await cache.set("__health_check__", "ok", 10);
    const val = await cache.get<string>("__health_check__");
    services.cache = {
      status: val === "ok" ? "healthy" : "degraded",
      latencyMs: Date.now() - cacheStart,
    };
  } catch {
    services.cache = {
      status: "degraded",
      latencyMs: Date.now() - cacheStart,
      message: "Redis not configured or unavailable",
    };
  }

  // Check migration status. The applied count is compared against the
  // migration journal so "table exists but nothing ever ran" reads as
  // degraded in production. Push-provisioned dev databases legitimately have
  // zero applied rows (drizzle-kit push bypasses the journal), so dev keeps
  // reporting healthy with an explanatory note instead of crying wolf.
  try {
    const migrationRows = await client.unsafe(
      `SELECT COUNT(*)::int AS total,
              MAX(created_at) AS last_applied
       FROM drizzle.__drizzle_migrations`
    );
    const row = migrationRows[0];
    const applied = Number(row?.total ?? 0);
    let journalCount = 0;
    try {
      const { readFileSync } = await import("node:fs");
      const journal = JSON.parse(
        readFileSync(process.cwd() + "/drizzle/meta/_journal.json", "utf8")
      ) as { entries?: unknown[] };
      journalCount = journal.entries?.length ?? 0;
    } catch {
      // journal unreadable (e.g. pruned from a container) — fall back to
      // presence-only semantics rather than a false alarm
    }
    const shortfall = journalCount > 0 && applied < journalCount;
    const isProd = process.env.NODE_ENV === "production";
    services.migrations = {
      status: shortfall && isProd ? "degraded" : "healthy",
      message: shortfall
        ? `${applied}/${journalCount} journal migrations applied${
            isProd ? " — run drizzle-kit migrate" : " (push-provisioned dev database)"
          }`
        : `${applied} applied, last: ${row?.last_applied ?? "none"}`,
    };
  } catch {
    // __drizzle_migrations table may not exist if migrations haven't run yet
    services.migrations = {
      status: "degraded",
      message: "Migration table not found — run drizzle-kit migrate",
    };
  }

  // Check last sync timestamp (sync_cursors has last_sync_started /
  // last_sync_completed — there is no last_synced_at column; querying one
  // made this sub-check throw on every request and permanently degraded
  // /api/health, which caused false alarms)
  try {
    const rows = await client.unsafe(
      `SELECT MAX(last_sync_completed) AS last_sync FROM sync_cursors`
    );
    const lastSync = rows[0]?.last_sync;
    services.sync = {
      status: lastSync ? "healthy" : "degraded",
      message: lastSync
        ? `Last sync: ${lastSync}`
        : "No sync data found",
    };
  } catch {
    services.sync = {
      status: "degraded",
      message: "Could not check sync status",
    };
  }

  // Aggregate status
  const allStatuses = Object.values(services).map((s) => s.status);
  let overallStatus: "healthy" | "degraded" | "unhealthy";

  if (allStatuses.includes("unhealthy")) {
    overallStatus = "unhealthy";
  } else if (allStatuses.includes("degraded")) {
    overallStatus = "degraded";
  } else {
    overallStatus = "healthy";
  }

  const httpStatus = overallStatus === "unhealthy" ? 503 : 200;

  return NextResponse.json(
    {
      status: overallStatus,
      timestamp: new Date().toISOString(),
      services,
    },
    { status: httpStatus }
  );
}
