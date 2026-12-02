/**
 * What the last recipe cron tick did, stored per endpoint in the
 * app_config 'cron_tick_status' row. Client-safe: the automation
 * page imports the view helpers, heartbeat.ts reads and writes the row.
 */
export interface CronTickStatus {
  lastSkippedAt?: string | null;
  lastSkipReason?: string | null;
  /** ISO expiry of the lease that caused the skip; the page formats it. */
  lastSkipLeaseUntil?: string | null;
  lastTickAt?: string | null;
  lastDeferredCount?: number | null;
  lastDeferredByOrg?: Record<string, number> | null;
}

export const RECIPE_CRON_ENDPOINT = "/api/recipes/cron";
export const RECIPE_CRON_LEASE_TTL_MS = 90_000;

/** The per-org slice the automation status API exposes; other orgs' ids never leave the server. */
export interface RecipeTickView {
  lastSkippedAt: string | null;
  lastSkipReason: string | null;
  lastSkipLeaseUntil: string | null;
  lastTickAt: string | null;
  deferredCount: number;
  /** Heartbeat of a tick that took the lease after the last completed tick and has not finished within the lease TTL. */
  unfinishedTickStartedAt: string | null;
  /** lastTickAt is older than the scheduler staleness threshold. */
  lastTickStale: boolean;
}

/** The recipe tick part of the GET /api/automation/status payload. */
export interface RecipeTickPayload {
  recipeTick: RecipeTickView | null;
  recipeTickError: string | null;
}

export type TickStatusParse<T> = { ok: true; value: T } | { ok: false; error: string };

const UNREADABLE = "so recipe tick skips and deferrals cannot be shown until the next completed tick rewrites it.";
export const RECIPE_TICK_READ_ERROR =
  "The recipe cron tick status could not be read from the database, so recipe tick skips and deferrals cannot be shown.";

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
/** Date.parse alone accepts "1" (the year 2001) and locale strings, so require the ISO shape the cron writes. */
const isTimestamp = (v: unknown): v is string => typeof v === "string" && ISO_8601.test(v) && !Number.isNaN(Date.parse(v));
const isCount = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0;

/**
 * One rule per CronTickStatus field. The mapped type makes tsc reject a new
 * field without a rule; null and absence both mean "not recorded".
 */
export const CRON_TICK_STATUS_FIELDS: {
  readonly [K in keyof Required<CronTickStatus>]: { expected: string; valid: (v: unknown) => boolean };
} = {
  lastSkippedAt: { expected: "an ISO timestamp", valid: isTimestamp },
  lastSkipReason: { expected: "text", valid: (v) => typeof v === "string" },
  lastSkipLeaseUntil: { expected: "an ISO timestamp", valid: isTimestamp },
  lastTickAt: { expected: "an ISO timestamp", valid: isTimestamp },
  lastDeferredCount: { expected: "a non-negative whole number", valid: isCount },
  lastDeferredByOrg: {
    expected: "a map of org ids to non-negative whole numbers",
    valid: (v) => isPlainObject(v) && Object.values(v).every(isCount),
  },
};

/** Parses the whole row. Only a missing row is empty; anything unreadable is an error. */
export function parseCronTickStatusRow(value: string | null | undefined): TickStatusParse<Record<string, unknown>> {
  if (value === null || value === undefined) return { ok: true, value: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return { ok: false, error: `The stored recipe cron tick status is not valid JSON, ${UNREADABLE}` };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: `The stored recipe cron tick status is not a JSON object, ${UNREADABLE}` };
  }
  return { ok: true, value: parsed };
}

/** Validates one endpoint's entry. Errors name the field, never its value (values can hold other orgs' ids). */
export function parseCronTickStatusEntry(entry: unknown): TickStatusParse<CronTickStatus | undefined> {
  if (entry === undefined) return { ok: true, value: undefined };
  if (!isPlainObject(entry)) {
    return { ok: false, error: `The stored recipe cron tick entry is not a JSON object, ${UNREADABLE}` };
  }
  const status: Record<string, unknown> = {};
  for (const [key, rule] of Object.entries(CRON_TICK_STATUS_FIELDS)) {
    if (!(key in entry)) continue;
    const v = entry[key];
    if (v !== null && !rule.valid(v)) {
      return { ok: false, error: `The stored recipe cron tick field ${key} is not ${rule.expected}, ${UNREADABLE}` };
    }
    status[key] = v;
  }
  return { ok: true, value: status as CronTickStatus };
}

export interface RecipeTickOptions {
  now: Date;
  /** The recipe cron's heartbeat, written when a tick takes the lease. */
  heartbeatAt?: string | null;
  /** The scheduler staleness threshold (STALE_THRESHOLD_MS, shared with isSchedulerStale). */
  staleAfterMs: number;
}

/** A skip counts only while no clean tick has completed after it; one benign overlap must not stay on the page. */
function skipIsCurrent(status: CronTickStatus): boolean {
  if (!status.lastSkippedAt) return false;
  if (!status.lastTickAt) return true;
  return Date.parse(status.lastSkippedAt) > Date.parse(status.lastTickAt);
}

/**
 * The heartbeat is written when a tick takes the lease and lastTickAt when it
 * completes, so a heartbeat after lastTickAt is a tick in flight. Once the
 * lease TTL has passed since it started, it was killed or crashed.
 */
function unfinishedTickStart(status: CronTickStatus, opts: RecipeTickOptions | undefined): string | null {
  const heartbeatAt = opts?.heartbeatAt;
  if (!opts || !isTimestamp(heartbeatAt)) return null;
  const started = Date.parse(heartbeatAt);
  if (status.lastTickAt && started <= Date.parse(status.lastTickAt)) return null;
  return opts.now.getTime() - started > RECIPE_CRON_LEASE_TTL_MS ? heartbeatAt : null;
}

export function recipeTickForOrg(
  status: CronTickStatus | undefined,
  orgId: string,
  opts?: RecipeTickOptions
): RecipeTickView | null {
  // No recorded tick is "nothing to report" only while no first tick has died after taking the lease.
  const s = status ?? {};
  const unfinishedTickStartedAt = unfinishedTickStart(s, opts);
  if (!status && !unfinishedTickStartedAt) return null;
  const skip = skipIsCurrent(s);
  const lastTickAt = s.lastTickAt ?? null;
  return {
    lastSkippedAt: skip ? (s.lastSkippedAt ?? null) : null,
    lastSkipReason: skip ? (s.lastSkipReason ?? null) : null,
    lastSkipLeaseUntil: skip ? (s.lastSkipLeaseUntil ?? null) : null,
    lastTickAt,
    deferredCount: s.lastDeferredByOrg?.[orgId] ?? 0,
    unfinishedTickStartedAt,
    lastTickStale: Boolean(opts && lastTickAt && opts.now.getTime() - Date.parse(lastTickAt) > opts.staleAfterMs),
  };
}

/** The status API's recipe tick slice from the raw 'cron_tick_status' row value. */
export function recipeTickPayloadFromRow(
  rowValue: string | null | undefined,
  orgId: string,
  opts: RecipeTickOptions
): RecipeTickPayload {
  const row = parseCronTickStatusRow(rowValue);
  if (!row.ok) return { recipeTick: null, recipeTickError: row.error };
  const entry = parseCronTickStatusEntry(row.value[RECIPE_CRON_ENDPOINT]);
  if (!entry.ok) return { recipeTick: null, recipeTickError: entry.error };
  return { recipeTick: recipeTickForOrg(entry.value, orgId, opts), recipeTickError: null };
}

export function describeRecipeTick(
  view: RecipeTickView | null | undefined,
  formatTime: (iso: string) => string
): string[] {
  const lines: string[] = [];
  if (view?.lastSkippedAt) {
    const reason = view.lastSkipReason ?? "no reason was recorded";
    const until = view.lastSkipLeaseUntil ? ` until ${formatTime(view.lastSkipLeaseUntil)}` : "";
    lines.push(`A recipe tick was skipped at ${formatTime(view.lastSkippedAt)} because ${reason}${until}.`);
  }
  if (view?.unfinishedTickStartedAt) {
    lines.push(
      `The last recipe tick started at ${formatTime(view.unfinishedTickStartedAt)} and has not recorded a finish within its ${RECIPE_CRON_LEASE_TTL_MS / 1000}-second lease, so it was stopped or crashed, or it is still running past its lease.`
    );
  }
  if (view && view.deferredCount > 0) {
    const n = view.deferredCount;
    const noun = n === 1 ? "recipe" : "recipes";
    lines.push(
      `${n} ${noun} ${n === 1 ? "was" : "were"} deferred to the next tick because the last recipe tick${view.lastTickAt ? ` at ${formatTime(view.lastTickAt)}` : ""} ran out of its time budget.`
    );
  }
  if (view?.lastTickAt && !view.unfinishedTickStartedAt) {
    if (view.lastTickStale) {
      lines.push(
        `The last recipe tick finished at ${formatTime(view.lastTickAt)}, longer ago than the scheduler staleness threshold, so due recipes may not have run since then.`
      );
    } else if (view.deferredCount === 0) {
      lines.push(`The last recipe tick at ${formatTime(view.lastTickAt)} ran every due recipe within its time budget.`);
    }
  }
  if (lines.length === 0) {
    lines.push("No recipe cron tick has been recorded yet, so there is no skip or deferral to report.");
  }
  return lines;
}

/** What the automation page renders: an error is always a warning line, never the empty "no tick" line. */
export function recipeTickBox(
  payload: Partial<RecipeTickPayload> | null | undefined,
  formatTime: (iso: string) => string
): { tone: "warning" | "neutral"; lines: string[] } {
  if (payload?.recipeTickError) return { tone: "warning", lines: [payload.recipeTickError] };
  const view = payload?.recipeTick ?? null;
  const warning = Boolean(
    view && (view.lastSkippedAt || view.deferredCount > 0 || view.unfinishedTickStartedAt || view.lastTickStale)
  );
  return { tone: warning ? "warning" : "neutral", lines: describeRecipeTick(view, formatTime) };
}
