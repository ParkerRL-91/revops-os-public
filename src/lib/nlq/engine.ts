/**
 * NLQ Engine
 *
 * Natural Language Query engine for RevOps OS. Translates plain-English
 * questions about deals/pipeline into validated SQL against crm_objects.
 *
 * Two paths:
 * 1. LLM-powered: sends schema + question to the AI provider for SQL generation
 * 2. Rule-based fallback: deterministic parser for common query patterns
 *
 * All generated SQL is validated before execution (SELECT-only, org_id scoped,
 * no writes, no multi-statement).
 *
 * makes the LLM-path schema context org-aware:
 * `buildSchemaContext` injects the org's `schemaSnapshot` properties, real
 * pipeline/stage IDs, active segment names, and metric keys into the prompt
 * when an `orgId` is supplied, and `getEffectiveFieldAliases` merges
 * `orgConfig.nlq.aliases` UNDER the hardcoded `FIELD_ALIASES` table (an org
 * alias sharing a built-in phrase overrides it; any other phrase is
 * additive — see src/lib/config/registry.ts nlqSchema). Every new parameter
 * is optional and defaults to `undefined`; `translateQuery`/`processNLQuery`
 * called with no `orgId` (as every pre-existing test and caller does) build
 * the exact same prompt string and consult the exact same `FIELD_ALIASES`
 * object as before this change — see engine.test.ts's schema-context parity
 * guard.
 */

import { client, db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { getAIProvider, isAIEnabled } from "@/lib/ai/provider";
import { DEAL_TYPE_PROPERTY, IS_CLOSED_PROPERTY } from "@/lib/bookings/properties";
import { getOrgConfigSection } from "@/lib/config/registry";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";
import type { SchemaSnapshot } from "@/types";

// ─── Types ──────────────────────────────────────────────────────

export interface FilterSpec {
  field: string;
  op: string;
  value: string;
}

export interface NLQTranslation {
  interpretation: string;
  filters: FilterSpec[];
  sql: string;
  confidence: number;
}

export interface NLQResult {
  interpretation: string;
  filters: FilterSpec[];
  sql: string;
  results: Record<string, unknown>[];
  rowCount: number;
  aiGenerated: boolean;
  error?: string;
}

// ─── Schema Knowledge ───────────────────────────────────────────

/** Maps common natural-language field names to JSONB property paths */
export const FIELD_ALIASES: Record<string, string> = {
  // Deal fields
  "deal name": "properties->>'dealname'",
  "name": "properties->>'dealname'",
  "dealname": "properties->>'dealname'",
  "amount": "properties->>'amount'",
  "deal amount": "properties->>'amount'",
  "value": "properties->>'amount'",
  "revenue": "properties->>'amount'",
  "stage": "properties->>'dealstage'",
  "deal stage": "properties->>'dealstage'",
  "dealstage": "properties->>'dealstage'",
  "pipeline": "properties->>'pipeline'",
  "close date": "properties->>'closedate'",
  "closedate": "properties->>'closedate'",
  "closing date": "properties->>'closedate'",
  "owner": "properties->>'hubspot_owner_id'",
  "rep": "properties->>'hubspot_owner_id'",
  "owner id": "properties->>'hubspot_owner_id'",
  "hubspot_owner_id": "properties->>'hubspot_owner_id'",
  "is closed": `properties->>'${IS_CLOSED_PROPERTY}'`,
  "closed": `properties->>'${IS_CLOSED_PROPERTY}'`,
  "create date": "properties->>'createdate'",
  "createdate": "properties->>'createdate'",
  "created": "properties->>'createdate'",
  "last activity": "properties->>'notes_last_updated'",
  "last activity date": "properties->>'notes_last_updated'",
  "source": "properties->>'hs_analytics_source'",
  "lead source": "properties->>'hs_analytics_source'",
  "deal type": `properties->>'${DEAL_TYPE_PROPERTY}'`,
  "type": `properties->>'${DEAL_TYPE_PROPERTY}'`,

  // Contact fields
  "first name": "properties->>'firstname'",
  "firstname": "properties->>'firstname'",
  "last name": "properties->>'lastname'",
  "lastname": "properties->>'lastname'",
  "email": "properties->>'email'",
  "lifecycle stage": "properties->>'lifecyclestage'",
  "lifecyclestage": "properties->>'lifecyclestage'",

  // Company fields
  "company": "properties->>'name'",
  "company name": "properties->>'name'",
  "domain": "properties->>'domain'",
  "industry": "properties->>'industry'",
};

/**
 * Base schema context, identical to the previous hardcoded
 * `SCHEMA_CONTEXT` constant. `buildSchemaContext` appends an optional
 * "Org schema" section when org context is supplied; called with no
 * argument (or an org with no schemaSnapshot/segments/metrics), it returns
 * this exact string — the byte-identical parity every pre-existing NLQ test
 * and caller depends on.
 */
function baseSchemaContext(): string {
  return `You are a SQL generator for a RevOps CRM database (PostgreSQL).

Tables:
- crm_objects: id (uuid), org_id (uuid), object_type (varchar), hubspot_id (varchar), properties (JSONB), last_modified_at (timestamp)
  object_type values: 'deals', 'contacts', 'companies', 'tickets'
  Common deal properties: dealname, amount (numeric string), dealstage, pipeline, closedate (ISO date string), hubspot_owner_id, hs_is_closed ('true'/'false'), createdate, notes_last_updated, hs_analytics_source, ${DEAL_TYPE_PROPERTY}
  Common contact properties: firstname, lastname, email, lifecyclestage
  Common company properties: name, domain, industry
- deal_stage_history: org_id, deal_hubspot_id, from_stage_id, from_stage_label, to_stage_id, to_stage_label, days_in_previous_stage (real), changed_at
- goals: org_id, name, type, target_value, period_type, period_start, period_end, owner_id
- quotas: org_id, period, total_quota, owner_id

Rules:
- ALL queries MUST include WHERE org_id = $1
- Access JSONB fields with: properties->>'field_name'
- Cast numeric JSONB: NULLIF(properties->>'amount', '')::numeric
- Deal amounts are stored in the deal's transaction currency. For the amount field, use HubSpot's precomputed home value: COALESCE(NULLIF(properties->>'amount_in_home_currency', '')::numeric, NULLIF(properties->>'amount', '')::numeric * COALESCE(NULLIF(properties->>'hs_exchange_rate', '')::numeric, 1)). For the other currency fields (hs_mrr, hs_arr, hs_tcv, hs_acv), multiply by COALESCE(NULLIF(properties->>'hs_exchange_rate', '')::numeric, 1) to convert to the home currency
- Cast date JSONB: (properties->>'closedate')::date
- For deals, always include: object_type = 'deals'
- For contacts: object_type = 'contacts'
- For companies: object_type = 'companies'
- LIMIT to 200 rows max
- Only SELECT queries
- No semicolons
- Return ONLY valid SQL, no markdown, no explanation
- Today's date: ${new Date().toISOString().split("T")[0]}`;
}

/** Org context injected into the LLM prompt by `buildSchemaContext`. */
export interface NlqOrgContext {
  schemaSnapshot?: SchemaSnapshot | null;
  segmentNames?: string[];
  metricKeys?: string[];
}

/**
 * Builds the LLM system prompt's schema section. With no `org` argument (or
 * an org contributing nothing — no schemaSnapshot, no segments, no metrics),
 * returns `baseSchemaContext()` verbatim: today's hardcoded prompt, byte for
 * byte. Otherwise appends an "Org schema" section listing the org's actual
 * pipeline/stage IDs (from `schemaSnapshot.pipelines`), a sample of its
 * discovered deal properties (from `schemaSnapshot.properties`), its active
 * segment names, and its metric registry keys — grounding the LLM in the
 * org's real data instead of only the generic property list above.
 */
export function buildSchemaContext(org?: NlqOrgContext): string {
  const base = baseSchemaContext();
  if (!org) return base;

  const sections: string[] = [];

  const pipelines = org.schemaSnapshot?.pipelines ?? [];
  if (pipelines.length > 0) {
    const pipelineLines = pipelines.map((p) => {
      const stageIds = p.stages.map((s) => s.id).join(", ");
      return `  - ${p.id} (${p.label}): stages = ${stageIds}`;
    });
    sections.push(`This org's actual pipelines and stage IDs (use these exact IDs, not generic guesses):\n${pipelineLines.join("\n")}`);
  }

  const dealProperties = org.schemaSnapshot?.properties?.deals ?? [];
  if (dealProperties.length > 0) {
    const names = dealProperties.slice(0, 40).map((p) => p.name).join(", ");
    sections.push(`This org's discovered deal properties (in addition to the common ones above): ${names}`);
  }

  if (org.segmentNames && org.segmentNames.length > 0) {
    sections.push(`This org's defined segments: ${org.segmentNames.join(", ")}`);
  }

  if (org.metricKeys && org.metricKeys.length > 0) {
    sections.push(`This org's metric registry keys: ${org.metricKeys.join(", ")}`);
  }

  if (sections.length === 0) return base;

  return `${base}\n\nOrg schema:\n${sections.join("\n\n")}`;
}

/**
 * Merges `orgConfig.nlq.aliases` UNDER the hardcoded `FIELD_ALIASES` table:
 * an org alias sharing a built-in phrase overrides it; any other phrase is
 * additive. Called with no `orgId` (or an org with no `nlq.aliases`, the
 * default `{}`), returns `FIELD_ALIASES` unchanged.
 */
export async function getEffectiveFieldAliases(orgId?: string): Promise<Record<string, string>> {
  if (!orgId) return FIELD_ALIASES;
  const nlqConfig = await getOrgConfigSection(orgId, "nlq");
  if (Object.keys(nlqConfig.aliases).length === 0) return FIELD_ALIASES;
  return { ...FIELD_ALIASES, ...nlqConfig.aliases };
}

/**
 * Resolves the org context `buildSchemaContext`/`getEffectiveFieldAliases`
 * need in one query: the org's `schemaSnapshot`, its active segment names,
 * and its metric registry keys (built-ins plus org-defined). Never throws
 * an org lookup failure resolves to `{}`, which `buildSchemaContext` treats
 * identically to no org context at all.
 */
export async function loadNlqOrgContext(orgId: string): Promise<NlqOrgContext> {
  try {
    const org = await db.query.organizations.findFirst({ where: eq(schema.organizations.id, orgId) });
    const segmentRows = await db.query.segmentDefinitions.findMany({
      where: eq(schema.segmentDefinitions.orgId, orgId),
    });
    const metricRows = await db.query.metricDefinitions.findMany({
      where: eq(schema.metricDefinitions.orgId, orgId),
    });

    return {
      schemaSnapshot: (org?.schemaSnapshot as SchemaSnapshot | null) ?? null,
      segmentNames: segmentRows.filter((s) => s.status !== "archived").map((s) => s.name),
      metricKeys: ["revenue", "win_rate", "weighted_pipeline", ...metricRows.filter((m) => m.status === "active").map((m) => m.key)],
    };
  } catch {
    return {};
  }
}

// ─── Relative Time Resolution ───────────────────────────────────

interface DateRange {
  start: string;
  end: string;
  label: string;
}

/**
 * Resolve relative time expressions to concrete ISO date strings.
 */
export function resolveRelativeTime(expr: string): DateRange | null {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth(); // 0-based
  const lower = expr.toLowerCase().trim();

  // "last N days"
  const lastNDays = lower.match(/last\s+(\d+)\s+days?/);
  if (lastNDays) {
    const days = parseInt(lastNDays[1], 10);
    const start = new Date(now);
    start.setDate(start.getDate() - days);
    return {
      start: start.toISOString().split("T")[0],
      end: now.toISOString().split("T")[0],
      label: `last ${days} days`,
    };
  }

  // "last N months"
  const lastNMonths = lower.match(/last\s+(\d+)\s+months?/);
  if (lastNMonths) {
    const months = parseInt(lastNMonths[1], 10);
    const start = new Date(year, month - months, 1);
    return {
      start: start.toISOString().split("T")[0],
      end: now.toISOString().split("T")[0],
      label: `last ${months} months`,
    };
  }

  // "this month"
  if (lower === "this month") {
    return {
      start: new Date(year, month, 1).toISOString().split("T")[0],
      end: new Date(year, month + 1, 0).toISOString().split("T")[0],
      label: "this month",
    };
  }

  // "last month"
  if (lower === "last month") {
    return {
      start: new Date(year, month - 1, 1).toISOString().split("T")[0],
      end: new Date(year, month, 0).toISOString().split("T")[0],
      label: "last month",
    };
  }

  // "this quarter"
  if (lower === "this quarter") {
    const qStart = Math.floor(month / 3) * 3;
    return {
      start: new Date(year, qStart, 1).toISOString().split("T")[0],
      end: new Date(year, qStart + 3, 0).toISOString().split("T")[0],
      label: "this quarter",
    };
  }

  // "last quarter"
  if (lower === "last quarter") {
    const qStart = Math.floor(month / 3) * 3 - 3;
    const qYear = qStart < 0 ? year - 1 : year;
    const adjustedStart = qStart < 0 ? qStart + 12 : qStart;
    return {
      start: new Date(qYear, adjustedStart, 1).toISOString().split("T")[0],
      end: new Date(qYear, adjustedStart + 3, 0).toISOString().split("T")[0],
      label: "last quarter",
    };
  }

  // "this year" / "year to date" / "ytd"
  if (lower === "this year" || lower === "year to date" || lower === "ytd") {
    return {
      start: new Date(year, 0, 1).toISOString().split("T")[0],
      end: now.toISOString().split("T")[0],
      label: "year to date",
    };
  }

  // "last year"
  if (lower === "last year") {
    return {
      start: new Date(year - 1, 0, 1).toISOString().split("T")[0],
      end: new Date(year - 1, 11, 31).toISOString().split("T")[0],
      label: "last year",
    };
  }

  // "Q1 2025", "q2 2026", etc.
  const qMatch = lower.match(/q([1-4])\s+(\d{4})/);
  if (qMatch) {
    const q = parseInt(qMatch[1], 10);
    const qYear = parseInt(qMatch[2], 10);
    const qStartMonth = (q - 1) * 3;
    return {
      start: new Date(qYear, qStartMonth, 1).toISOString().split("T")[0],
      end: new Date(qYear, qStartMonth + 3, 0).toISOString().split("T")[0],
      label: `Q${q} ${qYear}`,
    };
  }

  // "Q1" (implicit current year)
  const qOnlyMatch = lower.match(/^q([1-4])$/);
  if (qOnlyMatch) {
    const q = parseInt(qOnlyMatch[1], 10);
    const qStartMonth = (q - 1) * 3;
    return {
      start: new Date(year, qStartMonth, 1).toISOString().split("T")[0],
      end: new Date(year, qStartMonth + 3, 0).toISOString().split("T")[0],
      label: `Q${q} ${year}`,
    };
  }

  return null;
}

// ─── SQL Validation ─────────────────────────────────────────────

export interface ValidationResult {
  valid: boolean;
  reason?: string;
}

/**
 * Validate generated SQL for safety.
 */
export function validateSQL(sql: string): ValidationResult {
  const upper = sql.toUpperCase().trim();

  if (!upper.startsWith("SELECT")) {
    return { valid: false, reason: "Only SELECT queries are allowed" };
  }

  const blocked = [
    "INSERT", "UPDATE", "DELETE", "DROP", "ALTER", "TRUNCATE",
    "CREATE", "GRANT", "REVOKE", "EXEC", "EXECUTE", "COPY",
  ];
  for (const kw of blocked) {
    const regex = new RegExp(`\\b${kw}\\b`, "i");
    if (regex.test(sql)) {
      return { valid: false, reason: `Blocked keyword: ${kw}` };
    }
  }

  if (!sql.includes("$1")) {
    return { valid: false, reason: "Query must include org_id parameter ($1)" };
  }

  if (sql.includes(";")) {
    return { valid: false, reason: "Multi-statement queries are not allowed" };
  }

  if (sql.includes("--") || sql.includes("/*")) {
    return { valid: false, reason: "Comments are not allowed in queries" };
  }

  return { valid: true };
}

// ─── LLM-Based Translation ─────────────────────────────────────

/**
 * Translate a natural language query using the LLM provider.
 * Returns structured translation with interpretation, filters, SQL, and confidence.
 *
 * `orgId` is optional and defaults to `undefined`: every
 * pre-existing caller that doesn't pass it builds the exact same prompt as
 * before this change (see `buildSchemaContext`'s no-argument parity guarantee).
 * When supplied, the prompt's schema section is grounded in the org's real
 * pipelines/stages, discovered properties, segments, and metrics.
 */
export async function translateQuery(
  naturalLanguage: string,
  _schema?: string,
  conversationHistory?: string[],
  orgId?: string
): Promise<NLQTranslation> {
  const orgContext = orgId ? await loadNlqOrgContext(orgId) : undefined;
  const closedStageIds = resolveClosedStageIdsFromSnapshot(orgContext?.schemaSnapshot);

  if (!isAIEnabled()) {
    // Fall back to rule-based parser
    return ruleBasedTranslate(naturalLanguage, closedStageIds);
  }

  const provider = getAIProvider();

  // Build conversation context for refinement
  let conversationContext = "";
  if (conversationHistory && conversationHistory.length > 0) {
    conversationContext = `\n\nConversation history (use this to understand refinements):\n${conversationHistory
      .map((q, i) => `${i + 1}. ${q}`)
      .join("\n")}\n\nThe latest message may refine or modify the previous query. If so, apply the modification to the previous SQL.`;
  }

  const schemaContext = buildSchemaContext(orgContext);

  // Step 1: Generate interpretation + filters + SQL
  const response = await provider.analyze({
    system: `${schemaContext}

You are generating a query for a RevOps platform. Respond with ONLY a JSON object (no markdown) with this exact structure:
{
  "interpretation": "Human-readable description of what the query finds",
  "filters": [{"field": "field_name", "op": "operator", "value": "value"}],
  "sql": "SELECT ... FROM crm_objects WHERE org_id = $1 AND ...",
  "confidence": 0.0 to 1.0
}

Operators for filters: =, !=, >, <, >=, <=, LIKE, IN, BETWEEN, IS NULL, IS NOT NULL
confidence: 1.0 = exact match to intent, 0.5 = reasonable guess, 0.0 = can't translate

If the query is about something outside the available data (email content, call recordings, external data), set confidence to 0 and explain in interpretation.${conversationContext}`,
    prompt: naturalLanguage,
    maxTokens: 1024,
    temperature: 0.1,
  });

  try {
    const raw = response.text.trim().replace(/^```json?\n?/i, "").replace(/\n?```$/i, "").trim();
    const parsed = JSON.parse(raw);
    return {
      interpretation: parsed.interpretation || "Could not interpret query",
      filters: Array.isArray(parsed.filters) ? parsed.filters : [],
      sql: parsed.sql || "",
      confidence: typeof parsed.confidence === "number" ? parsed.confidence : 0,
    };
  } catch {
    // If JSON parsing fails, try to extract just SQL
    const sqlMatch = response.text.match(/SELECT[\s\S]+/i);
    if (sqlMatch) {
      return {
        interpretation: "AI-generated query (structured parsing failed, raw SQL extracted)",
        filters: [],
        sql: sqlMatch[0].replace(/```/g, "").trim(),
        confidence: 0.5,
      };
    }
    return ruleBasedTranslate(naturalLanguage, closedStageIds);
  }
}

// ─── Rule-Based Fallback Parser ─────────────────────────────────

/**
 * Deterministic rule-based parser for common RevOps query patterns.
 * Used when LLM is unavailable or as a fallback.
 */
// Home-currency deal amount: HubSpot's precomputed amount_in_home_currency,
// falling back to raw amount × exchange rate (see
// src/lib/metrics/home-currency.ts). Keeps NLQ totals consistent with the
// pipeline analytics convention.
const AMOUNT_HOME_SQL = `(${dealAmountHomeCurrencySql()})`;

/**
 * "closed-won"/"closed-lost" resolve to the literal `dealstage` values
 * 'closedwon'/'closedlost' by default. An org whose pipeline uses different stage IDs for its
 * closed-won/lost stages can pass its `schemaSnapshot`-resolved IDs here
 * instead (see `resolveClosedStageIdsFromSnapshot`); omitted, this resolves
 * to the exact literals every pre-existing caller/test depends on.
 */
export interface ClosedStageIds {
  won: string;
  lost: string;
}

const DEFAULT_CLOSED_STAGE_IDS: ClosedStageIds = { won: "closedwon", lost: "closedlost" };

/**
 * Resolves an org's closed-won/lost stage IDs from its `schemaSnapshot`
 * (probability 1 = won, 0 = lost — HubSpot's own convention, mirroring
 * src/app/api/setup/pipeline-detect/route.ts's `suggestStageOutcome`).
 * Falls back to `DEFAULT_CLOSED_STAGE_IDS` for whichever side (or both) no
 * stage matches, so a `schemaSnapshot` with no probability-1/0 stages
 * resolves to today's exact literals.
 */
export function resolveClosedStageIdsFromSnapshot(schemaSnapshot?: SchemaSnapshot | null): ClosedStageIds {
  const stages = (schemaSnapshot?.pipelines ?? []).flatMap((p) => p.stages);
  const won = stages.find((s) => s.probability === 1)?.id ?? DEFAULT_CLOSED_STAGE_IDS.won;
  const lost = stages.find((s) => s.probability === 0)?.id ?? DEFAULT_CLOSED_STAGE_IDS.lost;
  return { won, lost };
}

export function ruleBasedTranslate(
  naturalLanguage: string,
  closedStageIds: ClosedStageIds = DEFAULT_CLOSED_STAGE_IDS
): NLQTranslation {
  const q = naturalLanguage.toLowerCase().trim();
  const filters: FilterSpec[] = [];
  const conditions: string[] = ["org_id = $1", "object_type = 'deals'"];
  let select = `properties->>'dealname' AS deal_name, ${AMOUNT_HOME_SQL} AS amount, properties->>'dealstage' AS stage, properties->>'closedate' AS close_date, properties->>'hubspot_owner_id' AS owner_id`;
  let interpretation = "";
  let confidence = 0.6;

  // Detect object type
  let objectType: "deals" | "contacts" | "companies" = "deals";
  if (q.includes("contact") || q.includes("lead")) {
    objectType = "contacts";
    conditions[1] = "object_type = 'contacts'";
    select = "properties->>'firstname' AS first_name, properties->>'lastname' AS last_name, properties->>'email' AS email, properties->>'lifecyclestage' AS lifecycle_stage";
  } else if (q.includes("company") || q.includes("companies") || q.includes("account")) {
    objectType = "companies";
    conditions[1] = "object_type = 'companies'";
    select = "properties->>'name' AS company_name, properties->>'domain' AS domain, properties->>'industry' AS industry";
  }

  // Amount filters
  const amountOver = q.match(/(?:over|above|greater than|more than|>)\s*\$?([\d,]+k?)/);
  if (amountOver) {
    const val = parseAmount(amountOver[1]);
    conditions.push(`${AMOUNT_HOME_SQL} > ${val}`);
    filters.push({ field: "amount", op: ">", value: String(val) });
  }
  const amountUnder = q.match(/(?:under|below|less than|<)\s*\$?([\d,]+k?)/);
  if (amountUnder) {
    const val = parseAmount(amountUnder[1]);
    conditions.push(`${AMOUNT_HOME_SQL} < ${val}`);
    filters.push({ field: "amount", op: "<", value: String(val) });
  }

  // Open / closed deals
  if (q.includes("open deal") || q.includes("open pipeline")) {
    conditions.push(`(properties->>'${IS_CLOSED_PROPERTY}') != 'true'`);
    filters.push({ field: IS_CLOSED_PROPERTY, op: "!=", value: "true" });
  }
  if (q.includes("closed-won") || q.includes("closed won")) {
    conditions.push(`(properties->>'dealstage') = '${closedStageIds.won}'`);
    filters.push({ field: "dealstage", op: "=", value: closedStageIds.won });
  }
  if (q.includes("closed-lost") || q.includes("closed lost")) {
    conditions.push(`(properties->>'dealstage') = '${closedStageIds.lost}'`);
    filters.push({ field: "dealstage", op: "=", value: closedStageIds.lost });
  }

  // Time expressions
  const timeExpressions = [
    "last quarter", "this quarter", "last month", "this month",
    "this year", "last year", "year to date", "ytd",
  ];
  for (const te of timeExpressions) {
    if (q.includes(te)) {
      const range = resolveRelativeTime(te);
      if (range) {
        conditions.push(`(properties->>'closedate')::date >= '${range.start}'`);
        conditions.push(`(properties->>'closedate')::date <= '${range.end}'`);
        filters.push({ field: "closedate", op: "BETWEEN", value: `${range.start} AND ${range.end}` });
      }
    }
  }

  // "last N days" pattern
  const lastDaysMatch = q.match(/last\s+(\d+)\s+days?/);
  if (lastDaysMatch) {
    const range = resolveRelativeTime(lastDaysMatch[0]);
    if (range) {
      conditions.push(`(properties->>'closedate')::date >= '${range.start}'`);
      conditions.push(`(properties->>'closedate')::date <= '${range.end}'`);
      filters.push({ field: "closedate", op: "BETWEEN", value: `${range.start} AND ${range.end}` });
    }
  }

  // Quarter pattern: Q1 2025, Q2 2026
  const qMatch = q.match(/q([1-4])\s*(\d{4})/);
  if (qMatch) {
    const range = resolveRelativeTime(`Q${qMatch[1]} ${qMatch[2]}`);
    if (range) {
      conditions.push(`(properties->>'closedate')::date >= '${range.start}'`);
      conditions.push(`(properties->>'closedate')::date <= '${range.end}'`);
      filters.push({ field: "closedate", op: "BETWEEN", value: `${range.start} AND ${range.end}` });
    }
  }

  // Stale / no activity
  const staleMatch = q.match(/(?:stale|no activity|inactive|haven't had.*activity)\s*(?:in\s+)?(\d+)\+?\s*days?/);
  if (staleMatch) {
    const days = parseInt(staleMatch[1], 10);
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    conditions.push(`(properties->>'notes_last_updated')::date < '${cutoff.toISOString().split("T")[0]}'`);
    filters.push({ field: "notes_last_updated", op: "<", value: cutoff.toISOString().split("T")[0] });
  }

  // Aggregate queries
  let isAggregate = false;
  let sql: string;

  if (q.includes("total pipeline") || q.includes("total value") || q.includes("sum of")) {
    isAggregate = true;
    sql = `SELECT COUNT(*) AS deal_count, SUM(${AMOUNT_HOME_SQL}) AS total_amount FROM crm_objects WHERE ${conditions.join(" AND ")}`;
    interpretation = `Total pipeline value for ${objectType}`;
  } else if (q.includes("how many") || q.includes("count of") || q.match(/^\s*count\b/)) {
    isAggregate = true;
    sql = `SELECT COUNT(*) AS count FROM crm_objects WHERE ${conditions.join(" AND ")}`;
    interpretation = `Count of ${objectType}`;
  } else if (q.includes("average") || q.includes("avg")) {
    isAggregate = true;
    sql = `SELECT COUNT(*) AS deal_count, AVG(${AMOUNT_HOME_SQL}) AS avg_amount FROM crm_objects WHERE ${conditions.join(" AND ")}`;
    interpretation = `Average deal amount for ${objectType}`;
  } else {
    sql = `SELECT ${select} FROM crm_objects WHERE ${conditions.join(" AND ")} ORDER BY ${AMOUNT_HOME_SQL} DESC NULLS LAST LIMIT 100`;
    interpretation = `${objectType} matching: ${filters.map((f) => `${f.field} ${f.op} ${f.value}`).join(", ") || "all records"}`;
  }

  if (!isAggregate && filters.length > 0) {
    interpretation = `${objectType} where ${filters.map((f) => `${f.field} ${f.op} ${f.value}`).join(" and ")}`;
  }
  if (!interpretation) {
    interpretation = `Listing ${objectType}`;
    confidence = 0.4;
  }

  return { interpretation, filters, sql, confidence };
}

function parseAmount(raw: string): number {
  const cleaned = raw.replace(/,/g, "");
  if (cleaned.toLowerCase().endsWith("k")) {
    return parseFloat(cleaned.slice(0, -1)) * 1000;
  }
  return parseFloat(cleaned);
}

// ─── Query Execution ────────────────────────────────────────────

/**
 * Execute a validated NLQ-generated SQL query.
 */
export async function executeNLQuery(
  orgId: string,
  sql: string
): Promise<Record<string, unknown>[]> {
  const validation = validateSQL(sql);
  if (!validation.valid) {
    throw new Error(`Invalid query: ${validation.reason}`);
  }

  const rows = await client.unsafe(sql, [orgId]);
  return rows as unknown as Record<string, unknown>[];
}

// ─── Full Pipeline ──────────────────────────────────────────────

/**
 * Full NLQ pipeline: translate + validate + execute. `orgId` now also grounds
 * the LLM prompt via `translateQuery`'s org-aware
 * schema context — passing the org that already scopes execution costs
 * nothing new by the caller.
 */
export async function processNLQuery(
  orgId: string,
  query: string,
  conversationHistory?: string[]
): Promise<NLQResult> {
  // Step 1: Translate
  const translation = await translateQuery(query, undefined, conversationHistory, orgId);

  if (translation.confidence === 0) {
    return {
      interpretation: translation.interpretation,
      filters: translation.filters,
      sql: "",
      results: [],
      rowCount: 0,
      aiGenerated: isAIEnabled(),
      error: "I cannot answer this question with the available data.",
    };
  }

  // Step 2: Validate
  const validation = validateSQL(translation.sql);
  if (!validation.valid) {
    return {
      interpretation: translation.interpretation,
      filters: translation.filters,
      sql: translation.sql,
      results: [],
      rowCount: 0,
      aiGenerated: isAIEnabled(),
      error: `Generated query failed safety check: ${validation.reason}`,
    };
  }

  // Step 3: Execute
  try {
    const results = await executeNLQuery(orgId, translation.sql);
    return {
      interpretation: translation.interpretation,
      filters: translation.filters,
      sql: translation.sql,
      results: results.slice(0, 200),
      rowCount: results.length,
      aiGenerated: isAIEnabled(),
    };
  } catch (e) {
    return {
      interpretation: translation.interpretation,
      filters: translation.filters,
      sql: translation.sql,
      results: [],
      rowCount: 0,
      aiGenerated: isAIEnabled(),
      error: `Query execution failed: ${e instanceof Error ? e.message : "Unknown error"}`,
    };
  }
}
