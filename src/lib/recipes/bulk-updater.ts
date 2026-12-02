/**
 * Bulk Data Operations — applies mass CRM field updates from recipe results.
 *
 * Flow: Select recipe result → Map columns → Preview changes → Apply in batches
 */

import { client } from "@/lib/db";

// ─── Types ──────────────────────────────────────────────────────

export interface BulkUpdateMapping {
  identifierColumn: string; // column in result set that contains hubspot_id
  objectType: string; // deals, contacts, companies
  fieldColumn: string; // column in result set that contains the new value
  targetField: string; // CRM property to update
}

export interface BulkUpdatePreviewRecord {
  hubspotId: string;
  recordName: string;
  currentValue: string | null;
  newValue: string;
}

export interface BulkUpdatePreview {
  records: BulkUpdatePreviewRecord[];
  totalRecords: number;
  /** Timestamp this preview was taken — pass to applyBulkUpdate to guard against staleness. */
  snapshotAt: Date;
}

export interface BulkUpdateResult {
  total: number;
  updated: number;
  failed: number;
  skipped: number;
  /** Records rejected because the local record changed (e.g. a newer HubSpot sync) after the snapshot was taken. */
  staleSkipped: number;
  errors: string[];
  /** The records written locally, with the value written: the only rows the HubSpot leg may push. */
  applied: AppliedBulkUpdate[];
}

export interface AppliedBulkUpdate {
  id: string;
  value: string;
}

// ─── Preview ────────────────────────────────────────────────────

/**
 * Generate a preview of what a bulk update would change.
 */
export async function previewBulkUpdate(
  orgId: string,
  data: Record<string, unknown>[],
  mapping: BulkUpdateMapping,
  limit = 50
): Promise<BulkUpdatePreview> {
  const records: BulkUpdatePreviewRecord[] = [];

  for (const row of data.slice(0, limit)) {
    const hubspotId = String(row[mapping.identifierColumn] ?? "");
    const newValue = String(row[mapping.fieldColumn] ?? "");

    if (!hubspotId) continue;

    // Look up current value. Scope to object_type — a contact and a deal can
    // share a hubspot_id, so hubspot_id alone would preview the wrong record.
    const existing = await client.unsafe(
      `SELECT COALESCE(properties->>'dealname', properties->>'name', properties->>'email', hubspot_id) AS record_name,
              properties->>$3 AS current_value
       FROM crm_objects WHERE org_id = $1 AND hubspot_id = $2 AND object_type = $4 LIMIT 1`,
      [orgId, hubspotId, mapping.targetField, mapping.objectType]
    );

    records.push({
      hubspotId,
      recordName: String(existing[0]?.record_name ?? hubspotId),
      currentValue: existing[0]?.current_value != null ? String(existing[0].current_value) : null,
      newValue,
    });
  }

  return {
    records,
    totalRecords: data.filter((r) => r[mapping.identifierColumn]).length,
    snapshotAt: new Date(),
  };
}

// ─── Apply ──────────────────────────────────────────────────────

/**
 * Apply a bulk update to CRM records in the local database, in one
 * transaction: a failure on any record rolls every write back, and the result
 * then reports nothing applied.
 *
 * @param snapshotAt - When provided, guards against overwriting a record that has
 *   been modified (e.g. re-synced from a newer HubSpot edit) since the data being
 *   applied was captured. Records whose `last_modified_at` is newer than `snapshotAt`
 *   are rejected and counted in `staleSkipped` instead of being overwritten.
 */
export async function applyBulkUpdate(
  orgId: string,
  data: Record<string, unknown>[],
  mapping: BulkUpdateMapping,
  snapshotAt?: Date
): Promise<BulkUpdateResult> {
  const validRecords = data.filter((r) => r[mapping.identifierColumn] && r[mapping.fieldColumn] != null);
  const result: BulkUpdateResult = {
    total: validRecords.length,
    updated: 0,
    failed: 0,
    skipped: data.length - validRecords.length,
    staleSkipped: 0,
    errors: [],
    applied: [],
  };
  if (validRecords.length === 0) return result;

  const applied: AppliedBulkUpdate[] = [];
  const errors: string[] = [];
  let skipped = 0;
  let staleSkipped = 0;
  let current = "";

  try {
    await client.begin(async (tx) => {
      for (const row of validRecords) {
        const hubspotId = String(row[mapping.identifierColumn]);
        const newValue = String(row[mapping.fieldColumn]);
        current = hubspotId;

        // Scope every write to object_type — a contact and a deal can share a
        // hubspot_id, and hubspot_id alone would overwrite whichever row (or
        // both) matched.
        const updateResult = snapshotAt
          ? await tx.unsafe(
              `UPDATE crm_objects
               SET properties = jsonb_set(properties, $3::text[], to_jsonb($4::text)),
                   last_modified_at = NOW()
               WHERE org_id = $1 AND hubspot_id = $2 AND object_type = $6 AND last_modified_at <= $5::timestamptz
               RETURNING id`,
              [orgId, hubspotId, `{${mapping.targetField}}`, newValue, snapshotAt.toISOString(), mapping.objectType]
            )
          : await tx.unsafe(
              `UPDATE crm_objects
               SET properties = jsonb_set(properties, $3::text[], to_jsonb($4::text)),
                   last_modified_at = NOW()
               WHERE org_id = $1 AND hubspot_id = $2 AND object_type = $5
               RETURNING id`,
              [orgId, hubspotId, `{${mapping.targetField}}`, newValue, mapping.objectType]
            );

        if (updateResult.length > 0) {
          applied.push({ id: hubspotId, value: newValue });
        } else if (snapshotAt) {
          const stillExists = await tx.unsafe(
            `SELECT 1 FROM crm_objects WHERE org_id = $1 AND hubspot_id = $2 AND object_type = $3 LIMIT 1`,
            [orgId, hubspotId, mapping.objectType]
          );
          if (stillExists.length > 0) {
            staleSkipped++;
            errors.push(`${hubspotId}: skipped — record was modified more recently than this update's snapshot`);
          } else {
            skipped++;
          }
        } else {
          skipped++;
        }
      }
    });
  } catch (e) {
    result.failed = validRecords.length;
    result.errors.push(
      `Bulk update rolled back, no records were changed. ${current}: ${e instanceof Error ? e.message : "Unknown error"}`
    );
    return result;
  }

  result.updated = applied.length;
  result.applied = applied;
  result.skipped += skipped;
  result.staleSkipped = staleSkipped;
  result.errors = errors;
  return result;
}
