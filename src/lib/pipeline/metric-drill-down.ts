/**
 * Pure logic for the pipeline metric-card drill-down.
 *
 * The drill-down drawer lists the deals behind a metric card's number. To be
 * auditable, the drawer must query /api/crm/query with the exact same filter
 * specs the card's aggregation used, and its client-side math must mirror the
 * SQL in src/app/api/crm/query/route.ts (currency conversion via
 * hs_exchange_rate, weighted-pipeline probability sourcing, NULL handling).
 */

import type { PipelineMetricCard } from "@/hooks/use-pipeline-metrics";
import type { CrmFilterSpec } from "@/hooks/use-crm-query";
import { probabilityFraction } from "./probability";
import { resolveFieldLabel } from "@/lib/field-labels";

/**
 * Mirrors CURRENCY_FIELDS in src/app/api/crm/query/route.ts — fields whose
 * SUM/AVG/MIN/MAX the API multiplies by hs_exchange_rate.
 */
const CURRENCY_FIELDS = new Set(["amount", "hs_mrr", "hs_arr", "hs_tcv", "hs_acv"]);

export function isCurrencyField(field: string): boolean {
  return CURRENCY_FIELDS.has(field);
}

/**
 * Convert a metric card's saved filters into the operator-aware specs sent to
 * /api/crm/query. Cards saved before the operator-aware config UI have no
 * `op`: a plain value means equality and an array means "is any of".
 * Null-check operators carry no value; other filters with an empty value are
 * dropped (matching the config modal's save validation).
 */
export function cardFiltersToAdvanced(
  filters: PipelineMetricCard["filters"]
): CrmFilterSpec[] {
  const specs: CrmFilterSpec[] = [];
  for (const f of filters) {
    const op = f.op ?? (Array.isArray(f.value) ? "in" : "eq");
    if (op === "is_null" || op === "is_not_null") {
      specs.push({ field: f.field, op, value: "" });
      continue;
    }
    if (Array.isArray(f.value) ? f.value.length === 0 : !f.value) continue;
    specs.push({ field: f.field, op, value: f.value });
  }
  return specs;
}

export interface DrillDownRow {
  hubspotId: string;
  dealName: string;
  /** Deal amount converted via hs_exchange_rate, null when amount is missing or restricted */
  amount: number | null;
  /** The per-deal value this card's aggregation consumes (already fx-converted for currency fields) */
  metricValue: number | null;
  stageId: string | null;
  ownerId: string | null;
  closeDate: string | null;
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Map raw /api/crm/query `fields=` rows into drill-down rows, computing each
 * deal's contribution to the card's aggregate. Sorted by contribution
 * (largest first) so the biggest drivers of the number surface at the top.
 */
export function toDrillDownRows(
  rows: Record<string, unknown>[],
  card: Pick<PipelineMetricCard, "field" | "aggregation">
): DrillDownRow[] {
  const mapped = rows.map((r): DrillDownRow => {
    const fx = num(r.hs_exchange_rate) ?? 1;
    const rawAmount = num(r.amount);
    const amount = rawAmount === null ? null : rawAmount * fx;

    let metricValue: number | null;
    if (card.aggregation === "count") {
      metricValue = 1;
    } else if (card.aggregation === "weighted_pipeline") {
      // Mirrors WEIGHTED_PIPELINE_SQL: hs_deal_stage_probability falling back
      // to hs_forecast_probability. HubSpot stores 0-1 fractions; values > 1
      // are treated as a 0-100 scale (probabilityFraction, same CASE as the
      // SQL). NULL amounts contribute nothing to the SQL SUM, so they
      // contribute 0 here.
      const prob =
        num(r.hs_deal_stage_probability) ?? num(r.hs_forecast_probability) ?? 0;
      metricValue = amount === null ? 0 : amount * probabilityFraction(prob);
    } else {
      const raw = num(r[card.field]);
      metricValue =
        raw === null ? null : isCurrencyField(card.field) ? raw * fx : raw;
    }

    return {
      hubspotId: r.hubspot_id != null ? String(r.hubspot_id) : "",
      dealName: typeof r.dealname === "string" && r.dealname ? r.dealname : "Untitled deal",
      amount,
      metricValue,
      stageId: typeof r.dealstage === "string" && r.dealstage ? r.dealstage : null,
      ownerId:
        typeof r.hubspot_owner_id === "string" && r.hubspot_owner_id
          ? r.hubspot_owner_id
          : null,
      closeDate: typeof r.closedate === "string" && r.closedate ? r.closedate : null,
    };
  });

  return mapped.sort(
    (a, b) => (b.metricValue ?? -Infinity) - (a.metricValue ?? -Infinity)
  );
}

export interface DrillDownSummary {
  dealCount: number;
  /**
   * The card's aggregation recomputed over the fetched rows — equals the card
   * value when the list isn't truncated. Null when every row's metric value is
   * unavailable (e.g. field-level RBAC stripped the field) for a non-count card.
   */
  value: number | null;
}

/**
 * Recompute the card's aggregate from drill-down rows using the same NULL
 * semantics as the SQL aggregates: SUM/AVG/MIN/MAX skip NULL values (AVG
 * divides by the non-null count), COUNT counts every row.
 */
export function summarizeDrillDown(
  rows: DrillDownRow[],
  aggregation: PipelineMetricCard["aggregation"]
): DrillDownSummary {
  const dealCount = rows.length;
  if (aggregation === "count") return { dealCount, value: dealCount };

  const values = rows
    .map((r) => r.metricValue)
    .filter((v): v is number => v !== null);
  if (values.length === 0) {
    return { dealCount, value: dealCount === 0 ? 0 : null };
  }

  const sum = values.reduce((s, v) => s + v, 0);
  switch (aggregation) {
    case "sum":
    case "weighted_pipeline":
      return { dealCount, value: sum };
    case "avg":
      return { dealCount, value: sum / values.length };
    case "min":
      return { dealCount, value: Math.min(...values) };
    case "max":
      return { dealCount, value: Math.max(...values) };
    default:
      return { dealCount, value: sum };
  }
}

/** Human-readable label for what the card aggregates, shown in the drawer summary bar. */
export function aggregationLabel(
  card: Pick<PipelineMetricCard, "field" | "aggregation">
): string {
  switch (card.aggregation) {
    case "count":
      return "Deal count";
    case "sum":
      return `Sum of ${resolveFieldLabel(card.field)}`;
    case "avg":
      return `Average ${resolveFieldLabel(card.field)}`;
    case "min":
      return `Minimum ${resolveFieldLabel(card.field)}`;
    case "max":
      return `Maximum ${resolveFieldLabel(card.field)}`;
    case "weighted_pipeline":
      return "Weighted pipeline (amount × probability)";
    default:
      return resolveFieldLabel(card.field);
  }
}

const OP_PHRASES: Record<string, string> = {
  eq: "is",
  neq: "is not",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  in: "is any of",
  not_in: "is none of",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  date_gte: "on or after",
  date_lte: "on or before",
  is_null: "is empty",
  is_not_null: "is not empty",
};

/**
 * Render the applied filter specs as human-readable lines for the drawer
 * header, so the reader can audit exactly which deals make up the number.
 * `resolveValue` maps raw filter values (stage IDs, owner IDs) to labels.
 */
export function describeFilters(
  filters: CrmFilterSpec[],
  resolveValue: (field: string, value: string) => string = (_f, v) => v
): string[] {
  return filters.map((f) => {
    const label = resolveFieldLabel(f.field);
    const phrase = OP_PHRASES[f.op] ?? "is";
    if (f.op === "is_null" || f.op === "is_not_null") return `${label} ${phrase}`;
    const values = Array.isArray(f.value) ? f.value : [f.value];
    const shown = values.map((v) => resolveValue(f.field, String(v))).join(", ");
    return `${label} ${phrase} ${shown}`;
  });
}
