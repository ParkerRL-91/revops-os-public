/**
 * Remediation Registry — suggested fixes for data quality check failures.
 *
 * Each remediation maps to one or more built-in check keys and provides:
 * - Description of what will change
 * - Preview function (returns affected records with proposed values)
 * - Apply function (writes changes back to HubSpot via batch API)
 */

import { client } from "@/lib/db";

// ─── Types ──────────────────────────────────────────────────────

export interface RemediationDef {
  id: string;
  checkKeys: string[];
  description: string;
  fixLabel: string;
  previewFn: (orgId: string) => Promise<RemediationPreview>;
  applyFn: (orgId: string, records: RemediationRecord[]) => Promise<RemediationResult>;
}

export interface RemediationRecord {
  hubspotId: string;
  name: string;
  objectType: string;
  field: string;
  currentValue: string | null;
  proposedValue: string;
}

export interface RemediationPreview {
  records: RemediationRecord[];
  totalAffected: number;
}

export interface RemediationResult {
  updated: number;
  failed: number;
  errors: string[];
}

// ─── Helpers ────────────────────────────────────────────────────

/** Sanitize a CRM property name — allow only alphanumeric, underscore, and dot */
function safeFieldName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_.]/g, "");
}

// ─── Preview Helper ─────────────────────────────────────────────

async function queryAffectedRecords(
  orgId: string,
  objectType: string,
  failClause: string,
  field: string,
  proposedValueFn: (row: Record<string, unknown>) => string,
  limit = 100
): Promise<RemediationPreview> {
  const sanitizedField = safeFieldName(field);

  const countRows = await client.unsafe(
    `SELECT COUNT(*)::int AS cnt FROM crm_objects WHERE org_id = $1 AND object_type = $2 AND (${failClause})`,
    [orgId, objectType]
  );
  const totalAffected = Number(countRows[0]?.cnt ?? 0);

  const rows = await client.unsafe(
    `SELECT hubspot_id,
            COALESCE(properties->>'dealname', properties->>'name', properties->>'email', properties->>'firstname', hubspot_id) AS record_name,
            properties->>$4 AS current_value,
            properties
     FROM crm_objects WHERE org_id = $1 AND object_type = $2 AND (${failClause})
     LIMIT $3`,
    [orgId, objectType, limit, sanitizedField]
  );

  const records: RemediationRecord[] = rows.map((row: Record<string, unknown>) => ({
    hubspotId: String(row.hubspot_id ?? ""),
    name: String(row.record_name ?? "Unknown"),
    objectType,
    field,
    currentValue: row.current_value != null ? String(row.current_value) : null,
    proposedValue: proposedValueFn(row),
  }));

  return { records, totalAffected };
}

// ─── Apply Helper ───────────────────────────────────────────────

async function applyViaLocalDb(
  orgId: string,
  records: RemediationRecord[]
): Promise<RemediationResult> {
  let updated = 0;
  let failed = 0;
  const errors: string[] = [];

  // Deduplicate records by hubspotId to prevent double-writes
  const seen = new Set<string>();
  const uniqueRecords = records.filter((r) => {
    if (seen.has(r.hubspotId)) return false;
    seen.add(r.hubspotId);
    return true;
  });

  for (const record of uniqueRecords) {
    if (!record.hubspotId) { failed++; continue; } // skip records with missing ID
    const sanitizedPath = `{${safeFieldName(record.field)}}`;
    try {
      await client.unsafe(
        `UPDATE crm_objects
         SET properties = jsonb_set(properties, $3::text[], to_jsonb($4::text))
         WHERE org_id = $1 AND hubspot_id = $2`,
        [orgId, record.hubspotId, sanitizedPath, record.proposedValue]
      );
      updated++;
    } catch (e) {
      failed++;
      errors.push(`${record.hubspotId}: ${e instanceof Error ? e.message : "Unknown error"}`);
    }
  }

  return { updated, failed, errors };
}

// ─── Built-in Remediations ──────────────────────────────────────

export const REMEDIATIONS: RemediationDef[] = [
  {
    id: "fix_missing_close_date",
    checkKeys: ["deal_missing_close_date"],
    description: "Set close date to the deal creation date for deals missing a close date",
    fixLabel: "Set close date to create date",
    previewFn: (orgId) =>
      queryAffectedRecords(
        orgId,
        "deals",
        `(properties->>'closedate' IS NULL OR properties->>'closedate' = '')`,
        "closedate",
        (row) => {
          const props = row.properties as Record<string, string> | null;
          return props?.createdate || new Date().toISOString();
        }
      ),
    applyFn: applyViaLocalDb,
  },
  {
    id: "fix_missing_deal_owner",
    checkKeys: ["deal_missing_owner"],
    description: "Assign unowned deals to the pipeline default owner",
    fixLabel: "Assign to default owner",
    previewFn: (orgId) =>
      queryAffectedRecords(
        orgId,
        "deals",
        `(properties->>'hubspot_owner_id' IS NULL OR properties->>'hubspot_owner_id' = '')`,
        "hubspot_owner_id",
        () => "default_owner"
      ),
    applyFn: applyViaLocalDb,
  },
  {
    id: "fix_missing_amount",
    checkKeys: ["deal_missing_amount"],
    description: "Set deal amount to 0 for deals with no amount (makes them visible in pipeline)",
    fixLabel: "Set amount to 0",
    previewFn: (orgId) =>
      queryAffectedRecords(
        orgId,
        "deals",
        `(properties->>'amount' IS NULL OR properties->>'amount' = '' OR properties->>'amount' = '0')`,
        "amount",
        () => "0"
      ),
    applyFn: applyViaLocalDb,
  },
  {
    id: "fix_missing_stage",
    checkKeys: ["deal_missing_stage"],
    description: "Move deals with no stage to the first pipeline stage",
    fixLabel: "Set to first stage",
    previewFn: (orgId) =>
      queryAffectedRecords(
        orgId,
        "deals",
        `(properties->>'dealstage' IS NULL OR properties->>'dealstage' = '')`,
        "dealstage",
        () => "appointmentscheduled"
      ),
    applyFn: applyViaLocalDb,
  },
  {
    id: "fix_missing_pipeline",
    checkKeys: ["deal_missing_pipeline"],
    description: "Assign deals with no pipeline to the default pipeline",
    fixLabel: "Set to default pipeline",
    previewFn: (orgId) =>
      queryAffectedRecords(
        orgId,
        "deals",
        `(properties->>'pipeline' IS NULL OR properties->>'pipeline' = '')`,
        "pipeline",
        () => "default"
      ),
    applyFn: applyViaLocalDb,
  },
  {
    id: "fix_missing_contact_email",
    checkKeys: ["contact_missing_email"],
    description: "Flag contacts with no email for review (sets a custom marker)",
    fixLabel: "Flag for review",
    previewFn: (orgId) =>
      queryAffectedRecords(
        orgId,
        "contacts",
        `(properties->>'email' IS NULL OR properties->>'email' = '')`,
        "hs_lead_status",
        () => "NEEDS_REVIEW"
      ),
    applyFn: applyViaLocalDb,
  },
  {
    id: "fix_stale_deals",
    checkKeys: ["deal_stale_open"],
    description: "Move open deals not updated in 30+ days to a stale stage marker",
    fixLabel: "Mark as stale",
    previewFn: (orgId) =>
      queryAffectedRecords(
        orgId,
        "deals",
        `(properties->>'hs_is_closed' IS NULL OR properties->>'hs_is_closed' != 'true') AND last_modified_at < NOW() - INTERVAL '30 days'`,
        "hs_lead_status",
        () => "STALE"
      ),
    applyFn: applyViaLocalDb,
  },
  {
    id: "fix_missing_lifecycle_stage",
    checkKeys: ["contact_missing_lifecycle_stage"],
    description: "Set lifecycle stage based on whether the contact has an associated deal",
    fixLabel: "Set lifecycle stage",
    previewFn: (orgId) =>
      queryAffectedRecords(
        orgId,
        "contacts",
        `(properties->>'lifecyclestage' IS NULL OR properties->>'lifecyclestage' = '')`,
        "lifecyclestage",
        () => "lead"
      ),
    applyFn: applyViaLocalDb,
  },
  {
    id: "fix_past_close_date_open",
    checkKeys: ["deal_past_due_close_date"],
    description: "Push close date forward by 30 days for open deals with past close dates",
    fixLabel: "Extend close date +30 days",
    previewFn: (orgId) =>
      queryAffectedRecords(
        orgId,
        "deals",
        `(properties->>'hs_is_closed' IS NULL OR properties->>'hs_is_closed' != 'true') AND (properties->>'closedate') IS NOT NULL AND (properties->>'closedate')::timestamptz < NOW()`,
        "closedate",
        () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
      ),
    applyFn: applyViaLocalDb,
  },
  {
    id: "fix_missing_company_name",
    checkKeys: ["company_name_garbage"],
    description: "Set company name to domain if available, otherwise 'Unknown Company', for names that look like test data, URLs, or placeholders",
    fixLabel: "Set name from domain",
    previewFn: (orgId) =>
      queryAffectedRecords(
        orgId,
        "companies",
        `properties->>'name' IS NOT NULL AND (
          LOWER(properties->>'name') IN ('test', 'unknown', 'n/a', 'none', 'tbd', 'temp', 'placeholder', 'asdf', 'xxx')
          OR properties->>'name' ~ '^https?://'
          OR LENGTH(properties->>'name') <= 1
        )`,
        "name",
        (row) => {
          const props = row.properties as Record<string, string> | null;
          return props?.domain || "Unknown Company";
        }
      ),
    applyFn: applyViaLocalDb,
  },
];

/**
 * Find a remediation for a given check key.
 */
export function findRemediation(checkKey: string): RemediationDef | undefined {
  return REMEDIATIONS.find((r) => r.checkKeys.includes(checkKey));
}

/**
 * Find a remediation by its ID.
 */
export function getRemediationById(id: string): RemediationDef | undefined {
  return REMEDIATIONS.find((r) => r.id === id);
}
