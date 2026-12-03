/**
 * Loads an org's ReadinessContext for guided metrics: synced
 * object counts, how many records fill each property, the schema snapshot's
 * pipelines and properties, explicit field mappings, org settings, deal
 * currencies, quota targets and forecast submissions. Every query is scoped
 * to the org and parameterized; the populated-property count is one grouped
 * query per org, bounded by a statement timeout.
 */
import { CONFIG_REGISTRY, resolveConfigSection, type AnyConfigSectionDef } from "@/lib/config/registry";
import { resolvePeriod } from "@/lib/fiscal";
import type { SchemaSnapshot } from "@/types";
import { resolveDealTypeProperty } from "./params";
import type { PipelineInfo, PropertyInfo, ReadinessContext } from "./types";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rows = any[];
// Same shape as dryRunRecipe's client parameter (engine.ts): the app client and a test database's client both fit.
export interface SqlClient {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  unsafe: (...args: any[]) => Promise<Rows>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  begin: <T>(cb: (tx: { unsafe: (...args: any[]) => Promise<any[]> }) => Promise<T>) => Promise<T>;
}

const READINESS_TIMEOUT_MS = 15000;

function sectionValue<K extends "orgSettings" | "bookingsConfig">(orgConfig: Record<string, unknown>, key: K) {
  const def: AnyConfigSectionDef = CONFIG_REGISTRY[key];
  const raw = def.sectionStorage === "flat" ? orgConfig : orgConfig[key];
  return resolveConfigSection(def, raw) as Record<string, unknown>;
}

function snapshotPipelines(snapshot: SchemaSnapshot | null): PipelineInfo[] {
  if (!snapshot?.pipelines?.length) return [];
  return snapshot.pipelines.map((p) => ({
    id: String(p.id),
    label: p.label ?? String(p.id),
    stages: [...(p.stages ?? [])]
      .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0))
      .map((s) => ({ id: String(s.id), label: s.label ?? String(s.id), probability: s.probability })),
  }));
}

function snapshotProperties(snapshot: SchemaSnapshot | null): Partial<Record<string, PropertyInfo[]>> {
  const out: Partial<Record<string, PropertyInfo[]>> = {};
  for (const [object, props] of Object.entries(snapshot?.properties ?? {})) {
    out[object] = (props ?? []).map((p) => ({ name: p.name, label: p.label || p.name, type: p.type || "string" }));
  }
  return out;
}

/** The current quarter, month and year team quota totals (team rows, else the sum of rep rows; latest version). */
export function currentQuotaTargets(
  rows: { period: string; ownerId: string; totalQuota: number; version: number }[],
  fiscalYearStartMonth: number,
  today = new Date()
): ReadinessContext["quotaTargets"] {
  const iso = today.toISOString().slice(0, 10);
  const latest = new Map<string, { period: string; ownerId: string; totalQuota: number; version: number }>();
  for (const r of rows) {
    const key = `${r.period}|${r.ownerId}`;
    const prev = latest.get(key);
    if (!prev || r.version > prev.version) latest.set(key, r);
  }
  const out: ReadinessContext["quotaTargets"] = {};
  const byPeriod = new Map<string, { team: number | null; reps: number }>();
  for (const r of latest.values()) {
    const entry = byPeriod.get(r.period) ?? { team: null, reps: 0 };
    if (r.ownerId === "team") entry.team = Number(r.totalQuota);
    else entry.reps += Number(r.totalQuota);
    byPeriod.set(r.period, entry);
  }
  for (const [period, totals] of byPeriod) {
    const range = resolvePeriod(period, { fiscalYearStartMonth });
    if (!range || iso < range.start || iso > range.end) continue;
    const key = /^Q[1-4]-/.test(period) ? "this_quarter" : /^\d{4}$/.test(period) ? "this_year" : "this_month";
    const total = totals.team ?? totals.reps;
    if (total > 0) out[key] = total;
  }
  return out;
}

export async function loadReadinessContext(sql: SqlClient, orgId: string): Promise<ReadinessContext> {
  const [orgRow] = await sql.unsafe(`SELECT org_config, schema_snapshot FROM organizations WHERE id = $1`, [orgId]);
  const orgConfig = (orgRow?.org_config as Record<string, unknown>) ?? {};
  const snapshot = (orgRow?.schema_snapshot as SchemaSnapshot | null) ?? null;
  const orgSettings = sectionValue(orgConfig, "orgSettings");
  const bookings = sectionValue(orgConfig, "bookingsConfig");

  const counts = await sql.unsafe(
    `SELECT object_type, COUNT(*)::int AS n FROM crm_objects WHERE org_id = $1 GROUP BY object_type`,
    [orgId]
  );
  const populatedRows = await sql.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL statement_timeout = '${READINESS_TIMEOUT_MS}'`);
    return tx.unsafe(
      `SELECT o.object_type, e.key, COUNT(*)::int AS n
         FROM crm_objects o
         CROSS JOIN LATERAL jsonb_each_text(o.properties) e
        WHERE o.org_id = $1 AND e.value IS NOT NULL AND e.value <> ''
        GROUP BY o.object_type, e.key`,
      [orgId]
    );
  });
  const mappings = await sql.unsafe(
    `SELECT model_field, crm_property_name FROM forecast_field_mappings WHERE org_id = $1`,
    [orgId]
  );
  const currencies = await sql.unsafe(
    `SELECT DISTINCT properties->>'deal_currency_code' AS code FROM crm_objects
      WHERE org_id = $1 AND object_type = 'deals' AND COALESCE(properties->>'deal_currency_code', '') <> ''`,
    [orgId]
  );
  const quotaRows = await sql.unsafe(
    `SELECT period, owner_id AS "ownerId", total_quota AS "totalQuota", version FROM quotas WHERE org_id = $1`,
    [orgId]
  );
  const [submissions] = await sql.unsafe(`SELECT COUNT(*)::int AS n FROM forecast_submissions WHERE org_id = $1`, [orgId]);

  const objectCounts: Record<string, number> = {};
  for (const r of counts) objectCounts[String(r.object_type)] = Number(r.n);
  const populated: Record<string, Record<string, number>> = {};
  for (const r of populatedRows) (populated[String(r.object_type)] ??= {})[String(r.key)] = Number(r.n);
  const fieldMappings: Record<string, string> = {};
  for (const r of mappings) fieldMappings[String(r.model_field)] = String(r.crm_property_name);

  let pipelines = snapshotPipelines(snapshot);
  if (pipelines.length === 0) {
    const ids = await sql.unsafe(
      `SELECT DISTINCT properties->>'pipeline' AS id FROM crm_objects
        WHERE org_id = $1 AND object_type = 'deals' AND COALESCE(properties->>'pipeline', '') <> '' LIMIT 50`,
      [orgId]
    );
    pipelines = ids.map((r) => ({ id: String(r.id), label: String(r.id), stages: [] }));
  }

  const fiscalYearStartMonth = Number(orgSettings.fiscalYearStartMonth) || 1;
  const ctx: ReadinessContext = {
    objectCounts,
    populated,
    properties: snapshotProperties(snapshot),
    pipelines,
    fieldMappings,
    defaultPipeline: String(orgSettings.defaultPipeline ?? ""),
    fiscalYearStartMonth,
    renewalDealTypeValue: String(bookings.renewalDealTypeValue ?? ""),
    dealCurrencies: currencies.map((r) => String(r.code)),
    quotaTargets: currentQuotaTargets(
      quotaRows.map((r) => ({ period: String(r.period), ownerId: String(r.ownerId), totalQuota: Number(r.totalQuota), version: Number(r.version) })),
      fiscalYearStartMonth
    ),
    hasQuotas: quotaRows.length > 0,
    hasForecastSubmissions: Number(submissions?.n ?? 0) > 0,
    values: {},
  };

  // Distinct values for the value-list questions.
  const valueProps: [string, string][] = [["deals", "hs_analytics_source"], ["contacts", "lifecyclestage"]];
  const dealType = resolveDealTypeProperty(ctx);
  if (dealType) valueProps.push(["deals", dealType]);
  for (const [object, property] of valueProps) {
    const rows = await sql.unsafe(
      `SELECT DISTINCT properties->>$3 AS v FROM crm_objects
        WHERE org_id = $1 AND object_type = $2 AND COALESCE(properties->>$3, '') <> '' ORDER BY 1 LIMIT 200`,
      [orgId, object, property]
    );
    ctx.values[`${object}.${property}`] = rows.map((r) => String(r.v));
  }
  return ctx;
}
