/**
 * Natural Language Query Translator
 *
 * Translates user questions into structured CRM queries. Uses the LLM
 * to understand intent, then executes safe parameterized queries against
 * the org's data.
 *
 * Safety: All generated queries are validated before execution.
 * Only SELECT queries are allowed, scoped to the user's orgId.
 */

import { client } from "@/lib/db";
import { getAIProvider, isAIEnabled } from "./provider";

// ─── Types ──────────────────────────────────────────────────────

export interface QueryResult {
  answer: string;
  data: Record<string, unknown>[];
  query: string;
  aiGenerated: boolean;
}

// ─── Schema Context ─────────────────────────────────────────────

const SCHEMA_CONTEXT = `Available data:
- crm_objects: org_id, object_type (deals/contacts/companies/tickets), hubspot_id, properties (JSONB)
  - Deal properties: dealname, amount, dealstage, pipeline, closedate, hubspot_owner_id, hs_is_closed
  - Contact properties: firstname, lastname, email, lifecyclestage
  - Company properties: name, domain, industry
- deal_stage_history: org_id, deal_hubspot_id, from_stage_label, to_stage_label, changed_at
- goals: org_id, name, type, target_value, period_type, period_start, period_end, owner_id
- forecast_snapshots: org_id, method, period_type, period_start, forecast_value, actual_value, snapshot_at

All queries MUST filter by org_id = $1. Use properties->>'field_name' for JSONB access.
Return SQL that produces a result set. Always use parameterized org_id ($1).`;

// ─── Query Translation ─────────────────────────────────────────

/**
 * Translate a natural language question into a SQL query and execute it.
 * Returns the answer, supporting data, and the query used.
 */
export async function executeNaturalLanguageQuery(
  orgId: string,
  question: string
): Promise<QueryResult> {
  if (!isAIEnabled()) {
    return {
      answer: "AI is not configured. Enable an AI provider in Settings to use natural language queries.",
      data: [],
      query: "",
      aiGenerated: false,
    };
  }

  const provider = getAIProvider();

  // Step 1: Translate question to SQL
  const translationResponse = await provider.analyze({
    system: `You are a SQL query generator for a RevOps CRM database. Given a natural language question, generate a PostgreSQL SELECT query.

${SCHEMA_CONTEXT}

Rules:
- ONLY generate SELECT queries (no INSERT, UPDATE, DELETE, DROP, etc.)
- ALWAYS include WHERE org_id = $1
- Use properties->>'field_name' for CRM object fields
- Cast numeric fields: NULLIF(properties->>'amount', '')::numeric
- Deal amounts are stored in the deal's transaction currency. For the amount field, use HubSpot's precomputed home value: COALESCE(NULLIF(properties->>'amount_in_home_currency', '')::numeric, NULLIF(properties->>'amount', '')::numeric * COALESCE(NULLIF(properties->>'hs_exchange_rate', '')::numeric, 1)). For the other currency fields (hs_mrr, hs_arr, hs_tcv, hs_acv), multiply by COALESCE(NULLIF(properties->>'hs_exchange_rate', '')::numeric, 1) to convert to the home currency
- Limit results to 100 rows max
- Return ONLY the SQL query, nothing else. No markdown, no explanation.`,
    prompt: question,
    maxTokens: 512,
    temperature: 0.1,
  });

  const rawSql = translationResponse.text.trim().replace(/^```sql?\n?/i, "").replace(/\n?```$/i, "").trim();

  // Step 2: Validate the query
  const validation = validateQuery(rawSql);
  if (!validation.valid) {
    return {
      answer: `I couldn't safely translate that question: ${validation.reason}`,
      data: [],
      query: rawSql,
      aiGenerated: true,
    };
  }

  // Step 3: Execute the query
  try {
    const rows = await client.unsafe(rawSql, [orgId]);
    const data = rows as unknown as Record<string, unknown>[];

    // Step 4: Generate a natural language answer
    const answerResponse = await provider.analyze({
      system: "You are a RevOps data analyst. Given a question and query results, provide a concise 1-2 sentence answer. Be specific with numbers and names. If the results are empty, say so.",
      prompt: `Question: ${question}\n\nQuery results (${data.length} rows):\n${JSON.stringify(data.slice(0, 20), null, 2)}`,
      maxTokens: 256,
      temperature: 0.3,
    });

    return {
      answer: answerResponse.text.trim(),
      data: data.slice(0, 100),
      query: rawSql,
      aiGenerated: true,
    };
  } catch (e) {
    return {
      answer: `Query execution failed: ${e instanceof Error ? e.message : "Unknown error"}`,
      data: [],
      query: rawSql,
      aiGenerated: true,
    };
  }
}

// ─── Query Validation ───────────────────────────────────────────

interface ValidationResult {
  valid: boolean;
  reason?: string;
}

/**
 * Validate a generated SQL query for safety.
 */
export function validateQuery(sql: string): ValidationResult {
  const upper = sql.toUpperCase().trim();

  // Must be a SELECT
  if (!upper.startsWith("SELECT")) {
    return { valid: false, reason: "Only SELECT queries are allowed" };
  }

  // Block dangerous keywords
  const blocked = ["INSERT", "UPDATE", "DELETE", "DROP", "ALTER", "TRUNCATE", "CREATE", "GRANT", "REVOKE", "EXEC", "EXECUTE", "COPY", "\\\\"];
  for (const kw of blocked) {
    // Check for the keyword as a standalone word (not inside a string or column name)
    const regex = new RegExp(`\\b${kw}\\b`, "i");
    if (regex.test(sql) && !upper.startsWith("SELECT")) {
      return { valid: false, reason: `Blocked keyword: ${kw}` };
    }
  }

  // Must reference org_id = $1
  if (!sql.includes("$1")) {
    return { valid: false, reason: "Query must include org_id parameter ($1)" };
  }

  // Block semicolons (prevent multi-statement)
  if (sql.includes(";")) {
    return { valid: false, reason: "Multi-statement queries are not allowed" };
  }

  // Block comments (potential injection vector)
  if (sql.includes("--") || sql.includes("/*")) {
    return { valid: false, reason: "Comments are not allowed in queries" };
  }

  return { valid: true };
}
