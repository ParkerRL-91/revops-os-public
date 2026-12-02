import { db, schema, client } from "@/lib/db";
import { eq } from "drizzle-orm";
import {
  RECIPE_CRON_ENDPOINT,
  RECIPE_TICK_READ_ERROR,
  recipeTickPayloadFromRow,
  type CronTickStatus,
  type RecipeTickPayload,
} from "./tick-status";

const HEARTBEAT_KEY = "cron_heartbeats";
const TICK_STATUS_KEY = "cron_tick_status";

export interface CronHeartbeats {
  [endpoint: string]: string; // ISO timestamp of the last authorized hit
}

/**
 * The shortest cron cadence in the system is every 15 minutes (event detection,
 * recipe execution). A scheduler that has gone quiet for 2× that — 30 minutes
 * has missed at least one tick of its fastest job, which is the signal the
 * automation page uses to warn that the external scheduler looks dead.
 */
export const SHORTEST_CADENCE_MS = 15 * 60 * 1000;
export const STALE_THRESHOLD_MS = 2 * SHORTEST_CADENCE_MS;

function parseHeartbeats(value: string | null | undefined): CronHeartbeats {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? (parsed as CronHeartbeats) : {};
  } catch {
    return {};
  }
}

/** Read all recorded cron heartbeats keyed by endpoint path. */
export async function getCronHeartbeats(): Promise<CronHeartbeats> {
  const row = await db.query.appConfig.findFirst({
    where: eq(schema.appConfig.key, HEARTBEAT_KEY),
  });
  return parseHeartbeats(row?.value);
}

/**
 * Record that `endpoint` was hit (and authorized) just now. Merges into the
 * single `cron_heartbeats` app_config row so every cron path shares one
 * upserted JSON map. Best-effort: a heartbeat write must never fail the job it
 * is instrumenting, so callers should not await-throw on this.
 */
export async function recordCronHeartbeat(endpoint: string, at: Date = new Date()): Promise<void> {
  const current = await getCronHeartbeats();
  current[endpoint] = at.toISOString();
  const value = JSON.stringify(current);

  await db
    .insert(schema.appConfig)
    .values({ key: HEARTBEAT_KEY, value, updatedAt: at })
    .onConflictDoUpdate({
      target: schema.appConfig.key,
      set: { value, updatedAt: at },
    });
}

/**
 * Decide whether the external scheduler appears to be down: true when the most
 * recent heartbeat across all endpoints is older than STALE_THRESHOLD_MS, or
 * when no heartbeat has ever been recorded (nothing has ever called a cron
 * endpoint — the "never configured" case the automation page must surface).
 */
export function isSchedulerStale(
  heartbeats: CronHeartbeats,
  now: Date = new Date()
): boolean {
  const timestamps = Object.values(heartbeats)
    .map((iso) => Date.parse(iso))
    .filter((t) => !Number.isNaN(t));

  if (timestamps.length === 0) return true;

  const newest = Math.max(...timestamps);
  return now.getTime() - newest > STALE_THRESHOLD_MS;
}

/**
 * The viewing org's recipe tick slice for GET /api/automation/status. A read
 * failure or a malformed row is returned as recipeTickError, never as an
 * empty tick.
 */
export async function readRecipeTickPayload(
  orgId: string,
  opts: { now: Date; heartbeats: CronHeartbeats }
): Promise<RecipeTickPayload> {
  let rowValue: string | null;
  try {
    const row = await db.query.appConfig.findFirst({
      where: eq(schema.appConfig.key, TICK_STATUS_KEY),
    });
    rowValue = row ? row.value : null;
  } catch (e) {
    console.error("Failed to read recipe cron tick status:", e);
    return { recipeTick: null, recipeTickError: RECIPE_TICK_READ_ERROR };
  }
  return recipeTickPayloadFromRow(rowValue, orgId, {
    now: opts.now,
    heartbeatAt: opts.heartbeats[RECIPE_CRON_ENDPOINT] ?? null,
    staleAfterMs: STALE_THRESHOLD_MS,
  });
}

/**
 * Merge `patch` into `endpoint`'s entry of the 'cron_tick_status' row in one
 * statement, so a skipped tick and a finishing tick writing at the same moment
 * cannot overwrite each other's fields. An unparseable row is reset.
 */
export async function recordCronTickStatus(endpoint: string, patch: CronTickStatus): Promise<void> {
  await client.unsafe(
    `INSERT INTO app_config (key, value, updated_at)
     VALUES ($1, jsonb_build_object($2::text, $3::jsonb)::text, now() AT TIME ZONE 'UTC')
     ON CONFLICT (key) DO UPDATE SET
       value = (CASE
         WHEN NOT pg_input_is_valid(app_config.value, 'jsonb') THEN jsonb_build_object($2::text, $3::jsonb)
         WHEN jsonb_typeof(app_config.value::jsonb) <> 'object' THEN jsonb_build_object($2::text, $3::jsonb)
         WHEN jsonb_typeof(app_config.value::jsonb -> $2::text) = 'object'
           THEN app_config.value::jsonb || jsonb_build_object($2::text, (app_config.value::jsonb -> $2::text) || $3::jsonb)
         ELSE app_config.value::jsonb || jsonb_build_object($2::text, $3::jsonb)
       END)::text,
       updated_at = excluded.updated_at`,
    [TICK_STATUS_KEY, endpoint, JSON.stringify(patch)]
  );
}
