/**
 * Credit controls for the GTM hub: the org's standing cap and price,
 * per-spender budgets, and the spend breakdown that must add up to the ledger.
 *
 * Enforcement lives in credits.ts (the atomic reservation). This module is configuration and
 * reporting; nothing here can spend.
 */
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { gtmCreditBudgets, gtmCreditPeriods, gtmCreditPolicies } from "@/lib/db/gtm-schema";
import { ensurePeriod, monthEnd, monthStart, type CreditScopeType } from "./credits";

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export interface CreditPolicy {
  monthlyCap: number | null;
  creditPrice: number | null;
  priceCurrency: string | null;
}

export async function getCreditPolicy(orgId: string, provider: string): Promise<CreditPolicy> {
  const [row] = await db
    .select({ cap: gtmCreditPolicies.monthlyCap, price: gtmCreditPolicies.creditPrice, currency: gtmCreditPolicies.priceCurrency })
    .from(gtmCreditPolicies)
    .where(and(eq(gtmCreditPolicies.orgId, orgId), eq(gtmCreditPolicies.provider, provider)))
    .limit(1);
  return {
    monthlyCap: row?.cap == null ? null : num(row.cap),
    creditPrice: row?.price == null ? null : num(row.price),
    priceCurrency: row?.currency ?? null,
  };
}

/** Thrown for input the policy must refuse before it is stored. */
export class CreditPolicyError extends Error {}

/**
 * Sets the standing policy and applies a new cap to the current month immediately: a cap the
 * admin just set must hold now, not from next month.
 */
export async function setCreditPolicy(args: {
  orgId: string;
  provider: string;
  userId: string | null;
  monthlyCap: number | null;
  creditPrice?: number | null;
  priceCurrency?: string | null;
  at?: Date;
}): Promise<CreditPolicy> {
  const cap = args.monthlyCap;
  if (cap !== null && (!Number.isFinite(cap) || cap < 0)) throw new CreditPolicyError("The monthly cap must be zero or more.");
  const price = args.creditPrice ?? null;
  if (price !== null && (!Number.isFinite(price) || price <= 0)) throw new CreditPolicyError("The price per credit must be more than zero.");
  const currency = args.priceCurrency?.trim().toUpperCase() || null;
  if (price !== null && (!currency || !/^[A-Z]{3}$/.test(currency))) {
    throw new CreditPolicyError("A price per credit needs a three-letter currency code.");
  }

  const values = {
    monthlyCap: cap === null ? null : String(cap),
    creditPrice: price === null ? null : String(price),
    priceCurrency: price === null ? null : currency,
    updatedBy: args.userId,
    updatedAt: new Date(),
  };
  await db
    .insert(gtmCreditPolicies)
    .values({ orgId: args.orgId, provider: args.provider, ...values })
    .onConflictDoUpdate({ target: [gtmCreditPolicies.orgId, gtmCreditPolicies.provider], set: values });

  const at = args.at ?? new Date();
  await ensurePeriod({ orgId: args.orgId, provider: args.provider, at, defaultCap: cap });
  await db
    .update(gtmCreditPeriods)
    .set({ cap: cap === null ? null : String(cap), updatedAt: new Date() })
    .where(
      and(
        eq(gtmCreditPeriods.orgId, args.orgId),
        eq(gtmCreditPeriods.provider, args.provider),
        eq(gtmCreditPeriods.unit, "credit"),
        eq(gtmCreditPeriods.periodStart, monthStart(at))
      )
    );

  return getCreditPolicy(args.orgId, args.provider);
}

/** Creates or changes a spender's monthly budget. A budget of 0 stops its paid spending. */
export async function setScopeBudget(args: {
  orgId: string;
  provider: string;
  scopeType: CreditScopeType;
  scopeId: string;
  name: string;
  monthlyBudget: number;
}): Promise<{ id: string }> {
  if (!Number.isFinite(args.monthlyBudget) || args.monthlyBudget < 0) {
    throw new CreditPolicyError("A budget must be zero or more.");
  }
  const values = { name: args.name.slice(0, 255), monthlyBudget: String(args.monthlyBudget), updatedAt: new Date() };
  const [row] = await db
    .insert(gtmCreditBudgets)
    .values({ orgId: args.orgId, provider: args.provider, scopeType: args.scopeType, scopeId: args.scopeId, ...values })
    .onConflictDoUpdate({
      target: [gtmCreditBudgets.orgId, gtmCreditBudgets.provider, gtmCreditBudgets.scopeType, gtmCreditBudgets.scopeId],
      set: values,
    })
    .returning({ id: gtmCreditBudgets.id });
  return { id: row.id };
}

export interface BudgetStatus {
  id: string;
  scopeType: string;
  scopeId: string;
  name: string | null;
  monthlyBudget: number;
  used: number;
  /** True when no further paid spend fits this month (the spender is paused). */
  exhausted: boolean;
  resetsAt: string;
}

export async function listBudgets(orgId: string, provider: string, at = new Date()): Promise<BudgetStatus[]> {
  const rows = await db.execute(sql`
    SELECT b.id, b.scope_type, b.scope_id, b.name, b.monthly_budget, coalesce(bp.used, 0) AS used
    FROM gtm_credit_budgets b
    LEFT JOIN gtm_credit_budget_periods bp ON bp.budget_id = b.id AND bp.period_start = ${monthStart(at).toISOString()}::timestamptz
    WHERE b.org_id = ${orgId} AND b.provider = ${provider}
    ORDER BY b.name NULLS LAST, b.created_at`);
  return (rows as unknown as Record<string, unknown>[]).map((r) => {
    const budget = num(r.monthly_budget);
    const used = num(r.used);
    return {
      id: String(r.id),
      scopeType: String(r.scope_type),
      scopeId: String(r.scope_id),
      name: (r.name as string | null) ?? null,
      monthlyBudget: budget,
      used,
      exhausted: used >= budget,
      resetsAt: monthEnd(at).toISOString(),
    };
  });
}

export interface SpendLine {
  scopeType: string | null;
  scopeId: string | null;
  label: string;
  credits: number;
}

export interface SpendBreakdown {
  periodStart: string;
  periodEnd: string;
  /** The period's own `used` counter: what the cap is enforced against. */
  total: number;
  cap: number | null;
  lines: SpendLine[];
}

/**
 * This month's spend by what spent it. Each ledger entry's effect on the period counter is
 * reconstructed (a reserve adds its estimate; a settle, including a release, adds actual minus
 * reserved), so the lines sum to `total` exactly, which a test asserts.
 */
export async function spendBreakdown(orgId: string, provider: string, at = new Date()): Promise<SpendBreakdown> {
  const start = monthStart(at);
  const [period] = await db
    .select({ id: gtmCreditPeriods.id, used: gtmCreditPeriods.used, cap: gtmCreditPeriods.cap })
    .from(gtmCreditPeriods)
    .where(
      and(
        eq(gtmCreditPeriods.orgId, orgId),
        eq(gtmCreditPeriods.provider, provider),
        eq(gtmCreditPeriods.unit, "credit"),
        eq(gtmCreditPeriods.periodStart, start)
      )
    )
    .limit(1);
  const base = { periodStart: start.toISOString(), periodEnd: monthEnd(at).toISOString() };
  if (!period) return { ...base, total: 0, cap: null, lines: [] };

  const rows = await db.execute(sql`
    SELECT l.scope_type, l.scope_id,
      sum(CASE WHEN l.entry_type = 'reserve' THEN coalesce(l.estimated, 0)
               WHEN l.entry_type = 'settle' THEN coalesce(l.actual, 0) - coalesce(l.estimated, 0)
               ELSE 0 END) AS credits,
      max(b.name) AS budget_name,
      max(p.name) AS play_name,
      max(r.run_number) AS run_number
    FROM gtm_credit_ledger l
    LEFT JOIN gtm_credit_budgets b ON b.id = l.budget_id
    LEFT JOIN gtm_play_runs r ON l.scope_type = 'run' AND r.id::text = l.scope_id
    LEFT JOIN gtm_plays p ON p.id = r.play_id
    WHERE l.org_id = ${orgId} AND l.period_id = ${period.id}
    GROUP BY l.scope_type, l.scope_id
    ORDER BY credits DESC`);

  const lines = (rows as unknown as Record<string, unknown>[]).map((r) => ({
    scopeType: (r.scope_type as string | null) ?? null,
    scopeId: (r.scope_id as string | null) ?? null,
    label: lineLabel(r),
    credits: num(r.credits),
  }));
  return { ...base, total: num(period.used), cap: period.cap == null ? null : num(period.cap), lines };
}

function lineLabel(r: Record<string, unknown>): string {
  if (r.budget_name) return String(r.budget_name);
  if (r.scope_type === "run") return r.play_name ? `${String(r.play_name)} — run ${String(r.run_number ?? "")}`.trim() : "A GTM run";
  if (r.scope_type === "reveal") return "Contact reveals";
  if (r.scope_type === "monitor") return "A monitor";
  return "Earlier spend (before spend tracking by source)";
}

export interface LedgerEntry {
  id: string;
  createdAt: string;
  entryType: string;
  operation: string | null;
  estimated: number | null;
  actual: number | null;
  estimateVerified: boolean | null;
}

/** The ledger entries behind one breakdown line. */
export async function spendLineEntries(
  orgId: string,
  provider: string,
  scope: { type: string | null; id: string | null },
  at = new Date()
): Promise<LedgerEntry[]> {
  const rows = await db.execute(sql`
    -- created_at is a timestamp without time zone holding UTC wall-clock time. Formatted here,
    -- because postgres.js would read it as the Node process's local time (off by the server's
    -- UTC offset — seen live: 19:16 UTC rendered as 01:16 the next day on a US Central host).
    SELECT l.id, to_char(l.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
      l.entry_type, l.operation, l.estimated, l.actual, l.estimate_verified
    FROM gtm_credit_ledger l
    JOIN gtm_credit_periods p ON p.id = l.period_id
    WHERE l.org_id = ${orgId} AND p.provider = ${provider}
      AND p.period_start = ${monthStart(at).toISOString()}::timestamptz
      AND l.scope_type IS NOT DISTINCT FROM ${scope.type} AND l.scope_id IS NOT DISTINCT FROM ${scope.id}
    ORDER BY l.created_at DESC
    LIMIT 500`);
  return (rows as unknown as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    createdAt: String(r.created_at),
    entryType: String(r.entry_type),
    operation: (r.operation as string | null) ?? null,
    estimated: r.estimated == null ? null : num(r.estimated),
    actual: r.actual == null ? null : num(r.actual),
    estimateVerified: (r.estimate_verified as boolean | null) ?? null,
  }));
}

export interface EstimateAccuracy {
  operation: string;
  settlements: number;
  estimated: number;
  actual: number;
  /** actual / estimated; null when nothing was estimated. */
  ratio: number | null;
}

/** How settled costs compare to their estimates, per operation, over all time. */
export async function estimateAccuracy(orgId: string, provider: string): Promise<EstimateAccuracy[]> {
  const rows = await db.execute(sql`
    SELECT coalesce(operation, 'unknown') AS operation, count(*)::int AS n,
      sum(coalesce(estimated, 0)) AS estimated, sum(coalesce(actual, 0)) AS actual
    FROM gtm_credit_ledger
    WHERE org_id = ${orgId} AND provider = ${provider} AND entry_type = 'settle' AND coalesce(estimated, 0) > 0
    GROUP BY 1 ORDER BY 1`);
  return (rows as unknown as Record<string, unknown>[]).map((r) => {
    const estimated = num(r.estimated);
    const actual = num(r.actual);
    return { operation: String(r.operation), settlements: num(r.n), estimated, actual, ratio: estimated > 0 ? actual / estimated : null };
  });
}
