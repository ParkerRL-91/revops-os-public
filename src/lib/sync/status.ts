/**
 * Sync-status composer
 *
 * Pure aggregation from raw `sync_cursors` + `crm_objects` count reads into the
 * shape the onboarding connect step and any future status consumer read. Kept
 * free of drizzle/`db` so it is unit-testable per the project's "transformers
 * require tests" rule; the route (`/api/sync/status`) does the org-scoped reads
 * and hands the raw values here.
 */

export type SyncObjectStatus = "idle" | "syncing" | "completed" | "error" | "skipped";

export interface ObjectTypeStatus {
  status: SyncObjectStatus;
  lastSyncCompleted: string | null;
  recordCount: number;
  error: string | null;
  /** Present when status is "skipped" â€” the graceful missing-scope explanation. */
  note?: string;
}

export interface SyncStatusState {
  objectTypes: Record<string, ObjectTypeStatus>;
  /** True when at least one object type synced and every known type is completed/idle/skipped with no active sync. */
  allComplete: boolean;
  /** The first HARD error message across all cursors, or null. Missing-scope skips are excluded. */
  anyError: string | null;
  /** Object types gracefully skipped for insufficient HubSpot scope (€” deliberately not a hard error). */
  skipped: string[];
}

export interface SyncCursorRow {
  objectType: string;
  status: string;
  lastSyncCompleted: Date | null;
  errorMessage: string | null;
  recordCount: number;
}

export interface SyncCountRow {
  objectType: string;
  count: number;
}

function normalizeStatus(raw: string): SyncObjectStatus {
  if (raw === "syncing" || raw === "completed" || raw === "error") return raw;
  return "idle";
}

// Matches the exact message syncObjectType writes on the cursor when HubSpot
// returns MISSING_SCOPES (engine.ts: `Skipped â€” your HubSpot app is missing
// the required scope for ${objectType}.`). The engine records this on the
// cursor as status "error", but defines it as a graceful skip.
function isMissingScopeMessage(message: string | null): boolean {
  return message !== null && message.includes("missing the required scope");
}

/**
 * Compose sync status from raw, already-org-scoped DB reads.
 *
 * `recordCount` reflects the actual number of rows in `crm_objects` (the real,
 * queryable data) rather than the cursor's stored counter, so a "0 deals but
 * successful" state can never be reported as complete-with-data.
 *
 * `allComplete` requires at least one row synced AND no cursor in a `syncing`
 * or hard-`error` state â€” a genuinely completed sync, never a fabricated one.
 * Missing-scope skips (optional object types the HubSpot app can't read) count
 * as neither an error nor a blocker.
 */
export function composeSyncStatus(
  cursorRows: SyncCursorRow[],
  countRows: SyncCountRow[],
): SyncStatusState {
  const counts: Record<string, number> = {};
  for (const row of countRows) {
    counts[row.objectType] = Number(row.count) || 0;
  }

  const objectTypes: Record<string, ObjectTypeStatus> = {};
  const skipped: string[] = [];
  let anyError: string | null = null;
  let anySyncing = false;
  let totalRecords = 0;

  for (const cursor of cursorRows) {
    let status = normalizeStatus(cursor.status);
    const recordCount = counts[cursor.objectType] ?? 0;
    totalRecords += recordCount;

    if (status === "error" && isMissingScopeMessage(cursor.errorMessage)) {
      status = "skipped";
      skipped.push(cursor.objectType);
    }

    if (status === "syncing") anySyncing = true;
    if (status === "error" && anyError === null) {
      anyError = cursor.errorMessage ?? "Sync failed";
    }

    objectTypes[cursor.objectType] = {
      status,
      lastSyncCompleted: cursor.lastSyncCompleted
        ? cursor.lastSyncCompleted.toISOString()
        : null,
      recordCount,
      error: status === "error" ? cursor.errorMessage ?? "Sync failed" : null,
      ...(status === "skipped" ? { note: cursor.errorMessage ?? "Skipped" } : {}),
    };
  }

  // Surface object types that have rows but no cursor yet (defensive).
  for (const row of countRows) {
    if (!objectTypes[row.objectType]) {
      const recordCount = Number(row.count) || 0;
      totalRecords += recordCount;
      objectTypes[row.objectType] = {
        status: "idle",
        lastSyncCompleted: null,
        recordCount,
        error: null,
      };
    }
  }

  const allComplete = anyError === null && !anySyncing && totalRecords > 0;

  return { objectTypes, allComplete, anyError, skipped };
}
