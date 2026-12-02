/**
 * Reserving and settling provider credits.
 *
 * The whole module exists to make one guarantee: a run cannot spend past its cap, even when
 * two runs are spending at once. That guarantee rests entirely on the shape of a single
 * statement —
 *
 *   UPDATE gtm_credit_periods SET used = used + :amount
 *   WHERE … AND (cap IS NULL OR used + :amount <= cap)
 *
 * — and not on reading the row and deciding in TypeScript. Two runs that both read "900 of
 * 1000 used" both conclude they fit, and the cap that existed to stop exactly that is passed.
 * Postgres evaluates the predicate against the row it has locked, so the loser sees zero rows
 * updated and is refused. `gtm-schema.db.test.ts` asserts this pattern against a real database.
 *
 * The order is reserve → spend → settle, never spend → record. A session that dies mid-call
 * has already reserved, so the error is in the direction of over-reserving, which refuses a
 * later run. Recording after the fact loses the spend entirely whenever anything goes wrong,
 * and those errors only ever accumulate towards over-spending.
 */
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  gtmCreditBudgetPeriods,
  gtmCreditBudgets,
  gtmCreditLedger,
  gtmCreditPeriods,
  gtmCreditPolicies,
} from "@/lib/db/gtm-schema";
import type { CreditCost, CreditEstimate } from "./providers/types";
import { dispatchAlert } from "@/lib/automation/alert-dispatcher";
import { loadOrgTransportConfig } from "@/lib/automation/org-transport-config";

export type CreditUnit = "credit" | "request";

/**
 * Why a reservation was refused.
 *   no_cap — the org has not set a monthly cap; nothing paid runs until one exists.
 *   cap_exceeded — the org's monthly cap would be passed.
 *   budget_exceeded — the spender's own monthly budget would be passed.
 */
export type ReserveFailure = "no_cap" | "cap_exceeded" | "budget_exceeded" | "no_period";

/** What is spending: a GTM run, a monitor, or a contact reveal. Budgets attach to a scope. */
export type CreditScopeType = "run" | "monitor" | "reveal";
export interface CreditScope {
  type: CreditScopeType;
  id: string;
}

export interface ReserveRequest {
  orgId: string;
  provider: string;
  unit?: CreditUnit;
  /** The run this is for, so the ledger can be read back per run. */
  runId?: string | null;
  /** What is spending; a budget on this scope is enforced in the same transaction. */
  scope?: CreditScope | null;
  operation?: string | null;
  estimate: Pick<CreditEstimate, "expected" | "verified">;
}

export type ReserveResult =
  | { ok: true; reserved: number; used: number; cap: number | null; ledgerId: string }
  | {
      ok: false;
      reason: ReserveFailure;
      used: number;
      cap: number | null;
      remaining: number | null;
      /** Set when the spender's budget refused (budget_exceeded). */
      budget?: { id: string; monthlyBudget: number; used: number; resetsAt: Date };
    };

export interface SettleRequest {
  orgId: string;
  provider: string;
  unit?: CreditUnit;
  runId?: string | null;
  scope?: CreditScope | null;
  operation?: string | null;
  /** What was reserved up front, so the difference can be released. */
  reserved: number;
  /** What the provider actually billed. `cost.quantity` from the adapter. */
  cost: Pick<CreditCost, "quantity" | "balanceReported" | "requestId">;
  /** True when the call may have been billed but its response was lost. */
  maybeCharged?: boolean;
}

export interface SettleResult {
  used: number;
  /** Positive when the estimate was too high and credits were handed back. */
  released: number;
  ledgerId: string;
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** Credits are never negative, and a fractional reservation is still a reservation. */
function clampAmount(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** The period covering `at`, by calendar month in UTC. One row per org, provider and unit. */
export function monthStart(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
}

export function monthEnd(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1));
}

/**
 * Ensures the current period row exists, and returns it.
 *
 * `ON CONFLICT DO NOTHING` rather than a read-then-insert: two runs starting together would
 * both find nothing and both insert.
 */
export async function ensurePeriod(args: {
  orgId: string;
  provider: string;
  unit?: CreditUnit;
  at?: Date;
  /** Applied only when the row is created. Changing a cap later is a deliberate act. */
  defaultCap?: number | null;
  tx?: typeof db;
}): Promise<{ id: string; used: number; cap: number | null }> {
  const conn = args.tx ?? db;
  const unit = args.unit ?? "credit";
  const start = monthStart(args.at ?? new Date());
  // A new month inherits the org's standing cap, unless the caller names one.
  const defaultCap =
    args.defaultCap !== undefined ? args.defaultCap : await policyCap(conn, args.orgId, args.provider);

  await conn
    .insert(gtmCreditPeriods)
    .values({
      orgId: args.orgId,
      provider: args.provider,
      unit,
      periodStart: start,
      periodEnd: monthEnd(args.at ?? new Date()),
      cap: defaultCap === null || defaultCap === undefined ? null : String(defaultCap),
      used: "0",
    })
    .onConflictDoNothing();

  const [row] = await conn
    .select({ id: gtmCreditPeriods.id, used: gtmCreditPeriods.used, cap: gtmCreditPeriods.cap })
    .from(gtmCreditPeriods)
    .where(
      and(
        eq(gtmCreditPeriods.orgId, args.orgId),
        eq(gtmCreditPeriods.provider, args.provider),
        eq(gtmCreditPeriods.unit, unit),
        eq(gtmCreditPeriods.periodStart, start)
      )
    )
    .limit(1);

  return { id: row.id, used: num(row.used), cap: row.cap === null ? null : num(row.cap) };
}

/**
 * Reserves credits against the current period, or refuses.
 *
 * The conditional UPDATE is the entire safety property. Do not replace it with a read followed
 * by a write, however much clearer that looks.
 */
export async function reserveCredits(req: ReserveRequest): Promise<ReserveResult> {
  const unit = req.unit ?? "credit";
  const amount = clampAmount(req.estimate.expected);
  const at = new Date();
  const start = monthStart(at);

  const outcome = await db
    .transaction(async (tx) => {
      const conn = tx as unknown as typeof db;
      const period = await ensurePeriod({ orgId: req.orgId, provider: req.provider, unit, at, tx: conn });

      // No cap, no spend. Checked before any counter moves.
      if (period.cap === null) {
        return { ok: false as const, reason: "no_cap" as const, used: period.used, cap: null, remaining: null };
      }

      // The spender's own budget, locked and incremented in this transaction.
      const budget = req.scope ? await findBudget(conn, req.orgId, req.provider, req.scope) : null;
      if (budget) {
        const bp = await ensureBudgetPeriod(conn, req.orgId, budget.id, start);
        const bumped = await conn
          .update(gtmCreditBudgetPeriods)
          .set({ used: sql`${gtmCreditBudgetPeriods.used} + ${String(amount)}::numeric`, updatedAt: at })
          .where(
            and(
              eq(gtmCreditBudgetPeriods.id, bp.id),
              sql`${gtmCreditBudgetPeriods.used} + ${String(amount)}::numeric <= ${String(budget.monthlyBudget)}::numeric`
            )
          )
          .returning({ used: gtmCreditBudgetPeriods.used });
        if (bumped.length === 0) {
          return {
            ok: false as const,
            reason: "budget_exceeded" as const,
            used: period.used,
            cap: period.cap,
            remaining: Math.max(0, period.cap - period.used),
            budget: { id: budget.id, monthlyBudget: budget.monthlyBudget, used: bp.used, resetsAt: monthEnd(at) },
          };
        }
      }

      // The predicate travels with the write. This is the line that holds the cap.
      const updated = await conn
        .update(gtmCreditPeriods)
        .set({ used: sql`${gtmCreditPeriods.used} + ${String(amount)}::numeric`, updatedAt: at })
        .where(
          and(
            eq(gtmCreditPeriods.id, period.id),
            sql`${gtmCreditPeriods.cap} IS NOT NULL AND ${gtmCreditPeriods.used} + ${String(amount)}::numeric <= ${gtmCreditPeriods.cap}`
          )
        )
        .returning({ used: gtmCreditPeriods.used, cap: gtmCreditPeriods.cap });

      if (updated.length === 0) {
        // Undo the budget increment above: the org cap refused, so nothing was reserved.
        throw new CapRefusal({
          ok: false,
          reason: "cap_exceeded",
          used: period.used,
          cap: period.cap,
          remaining: Math.max(0, period.cap - period.used),
        });
      }

      const [row] = updated;
      const [ledger] = await conn
        .insert(gtmCreditLedger)
        .values({
          orgId: req.orgId,
          provider: req.provider,
          periodId: period.id,
          runId: req.runId ?? null,
          scopeType: req.scope?.type ?? null,
          scopeId: req.scope?.id ?? null,
          budgetId: budget?.id ?? null,
          entryType: "reserve",
          operation: req.operation ?? null,
          estimated: String(amount),
          estimateVerified: req.estimate.verified,
        })
        .returning({ id: gtmCreditLedger.id });

      return {
        ok: true as const,
        reserved: amount,
        used: num(row.used),
        cap: row.cap === null ? null : num(row.cap),
        ledgerId: ledger.id,
        budgetId: budget?.id ?? null,
      };
    })
    .catch((e: unknown) => {
      if (e instanceof CapRefusal) return e.result;
      throw e;
    });

  if (outcome.ok) {
    void checkCreditThresholds({ orgId: req.orgId, provider: req.provider, unit, budgetId: outcome.budgetId, at }).catch(
      (e: unknown) => console.error("[gtm] credit threshold check failed:", e instanceof Error ? e.message : e)
    );
    const { budgetId: _budgetId, ...result } = outcome;
    void _budgetId;
    return result;
  }
  return outcome;
}

class CapRefusal extends Error {
  constructor(readonly result: Extract<ReserveResult, { ok: false }>) {
    super("cap_exceeded");
  }
}

async function policyCap(conn: typeof db, orgId: string, provider: string): Promise<number | null> {
  const [row] = await conn
    .select({ cap: gtmCreditPolicies.monthlyCap })
    .from(gtmCreditPolicies)
    .where(and(eq(gtmCreditPolicies.orgId, orgId), eq(gtmCreditPolicies.provider, provider)))
    .limit(1);
  return row?.cap === null || row?.cap === undefined ? null : num(row.cap);
}

async function findBudget(
  conn: typeof db,
  orgId: string,
  provider: string,
  scope: CreditScope
): Promise<{ id: string; monthlyBudget: number } | null> {
  const [row] = await conn
    .select({ id: gtmCreditBudgets.id, monthlyBudget: gtmCreditBudgets.monthlyBudget })
    .from(gtmCreditBudgets)
    .where(
      and(
        eq(gtmCreditBudgets.orgId, orgId),
        eq(gtmCreditBudgets.provider, provider),
        eq(gtmCreditBudgets.scopeType, scope.type),
        eq(gtmCreditBudgets.scopeId, scope.id)
      )
    )
    .limit(1);
  return row ? { id: row.id, monthlyBudget: num(row.monthlyBudget) } : null;
}

async function ensureBudgetPeriod(
  conn: typeof db,
  orgId: string,
  budgetId: string,
  start: Date
): Promise<{ id: string; used: number }> {
  await conn
    .insert(gtmCreditBudgetPeriods)
    .values({ orgId, budgetId, periodStart: start, used: "0" })
    .onConflictDoNothing();
  const [row] = await conn
    .select({ id: gtmCreditBudgetPeriods.id, used: gtmCreditBudgetPeriods.used })
    .from(gtmCreditBudgetPeriods)
    .where(and(eq(gtmCreditBudgetPeriods.budgetId, budgetId), eq(gtmCreditBudgetPeriods.periodStart, start)))
    .limit(1);
  return { id: row.id, used: num(row.used) };
}

/**
 * Settles a reservation against what the provider actually billed.
 *
 * Apollo does not charge for a miss, so the settled cost is almost always below the estimate
 * and the difference is released. A cost ABOVE the reservation is still recorded in full: the
 * cap is a gate on what we plan to spend, not a fiction about what was spent.
 */
export async function settleCredits(req: SettleRequest): Promise<SettleResult> {
  const unit = req.unit ?? "credit";
  const at = new Date();
  const start = monthStart(at);
  const actual = clampAmount(req.cost.quantity);
  const reserved = clampAmount(req.reserved);
  const delta = actual - reserved;

  const period = await ensurePeriod({ orgId: req.orgId, provider: req.provider, unit, at });

  // Unconditional: a settlement records what happened and is never refused by the cap. The
  // gate already did its job at reservation time.
  const [row] = await db
    .update(gtmCreditPeriods)
    .set({
      used: sql`greatest(0, ${gtmCreditPeriods.used} + ${String(delta)}::numeric)`,
      balanceReported:
        req.cost.balanceReported === null || req.cost.balanceReported === undefined
          ? sql`${gtmCreditPeriods.balanceReported}`
          : String(req.cost.balanceReported),
      balanceReportedAt:
        req.cost.balanceReported === null || req.cost.balanceReported === undefined
          ? sql`${gtmCreditPeriods.balanceReportedAt}`
          : at,
      updatedAt: at,
    })
    .where(
      and(
        eq(gtmCreditPeriods.orgId, req.orgId),
        eq(gtmCreditPeriods.provider, req.provider),
        eq(gtmCreditPeriods.unit, unit),
        eq(gtmCreditPeriods.periodStart, start)
      )
    )
    .returning({ used: gtmCreditPeriods.used });

  // Keep the spender's budget in step with the org period.
  const budget = req.scope ? await findBudget(db, req.orgId, req.provider, req.scope) : null;
  if (budget) {
    const bp = await ensureBudgetPeriod(db, req.orgId, budget.id, start);
    await db
      .update(gtmCreditBudgetPeriods)
      .set({ used: sql`greatest(0, ${gtmCreditBudgetPeriods.used} + ${String(delta)}::numeric)`, updatedAt: at })
      .where(eq(gtmCreditBudgetPeriods.id, bp.id));
  }

  const [ledger] = await db
    .insert(gtmCreditLedger)
    .values({
      orgId: req.orgId,
      provider: req.provider,
      periodId: period.id,
      runId: req.runId ?? null,
      scopeType: req.scope?.type ?? null,
      scopeId: req.scope?.id ?? null,
      budgetId: budget?.id ?? null,
      entryType: "settle",
      operation: req.operation ?? null,
      estimated: String(reserved),
      actual: String(actual),
      balanceReported:
        req.cost.balanceReported === null || req.cost.balanceReported === undefined
          ? null
          : String(req.cost.balanceReported),
      providerRequestId: req.cost.requestId ?? null,
      maybeCharged: req.maybeCharged === true,
    })
    .returning({ id: gtmCreditLedger.id });

  return { used: num(row?.used), released: Math.max(0, reserved - actual), ledgerId: ledger.id };
}

/**
 * Hands a whole reservation back, for a call that never happened.
 *
 * Only safe when nothing was sent. A call that reached the provider and lost its response goes
 * through settle with `maybeCharged`, because releasing it would quietly restore credits that
 * may already be gone.
 */
export async function releaseCredits(req: {
  orgId: string;
  provider: string;
  unit?: CreditUnit;
  runId?: string | null;
  scope?: CreditScope | null;
  operation?: string | null;
  amount: number;
  note?: string;
}): Promise<{ used: number; ledgerId: string }> {
  const settled = await settleCredits({
    orgId: req.orgId,
    provider: req.provider,
    unit: req.unit,
    runId: req.runId,
    scope: req.scope,
    operation: req.operation,
    reserved: req.amount,
    cost: { quantity: 0 },
  });
  return { used: settled.used, ledgerId: settled.ledgerId };
}

/** What is left in the current period. `null` remaining means uncapped. */
export async function creditBalance(args: {
  orgId: string;
  provider: string;
  unit?: CreditUnit;
  at?: Date;
}): Promise<{ used: number; cap: number | null; remaining: number | null; balanceReported: number | null }> {
  const unit = args.unit ?? "credit";
  const [row] = await db
    .select({
      used: gtmCreditPeriods.used,
      cap: gtmCreditPeriods.cap,
      balanceReported: gtmCreditPeriods.balanceReported,
    })
    .from(gtmCreditPeriods)
    .where(
      and(
        eq(gtmCreditPeriods.orgId, args.orgId),
        eq(gtmCreditPeriods.provider, args.provider),
        eq(gtmCreditPeriods.unit, unit),
        eq(gtmCreditPeriods.periodStart, monthStart(args.at ?? new Date()))
      )
    )
    .limit(1);

  if (!row) return { used: 0, cap: null, remaining: null, balanceReported: null };
  const used = num(row.used);
  const cap = row.cap === null ? null : num(row.cap);
  return {
    used,
    cap,
    remaining: cap === null ? null : Math.max(0, cap - used),
    balanceReported: row.balanceReported === null ? null : num(row.balanceReported),
  };
}

// ─── Threshold alerts ──────────────────────────────

const THRESHOLDS = [
  { pct: 80, column: "alerted_80_at", severity: "warning" as const },
  { pct: 100, column: "alerted_100_at", severity: "error" as const },
];

/** Alert channels for credit thresholds; unconfigured channels are skipped by the transports. */
const CREDIT_ALERT_CONFIG = { channels: ["in_app", "email", "slack"] as ("in_app" | "email" | "slack")[], severity: "all" as const, cooldownMinutes: 0 };

/**
 * Sends each 80% / 100% alert at most once per period, for the org cap and for a budget.
 *
 * The claim is a conditional UPDATE on the alerted_*_at column, so two spenders crossing the
 * line at the same moment cannot both send it: only the one whose UPDATE returns a row does.
 */
export async function checkCreditThresholds(args: {
  orgId: string;
  provider: string;
  unit?: CreditUnit;
  budgetId?: string | null;
  at?: Date;
}): Promise<{ sent: string[] }> {
  const at = args.at ?? new Date();
  const start = monthStart(at);
  const unit = args.unit ?? "credit";
  const sent: string[] = [];

  for (const t of THRESHOLDS) {
    const rows = await db.execute(sql`
      UPDATE gtm_credit_periods SET ${sql.raw(t.column)} = now()
      WHERE org_id = ${args.orgId} AND provider = ${args.provider} AND unit = ${unit}
        AND period_start = ${start.toISOString()}::timestamptz
        AND ${sql.raw(t.column)} IS NULL AND cap IS NOT NULL AND cap > 0
        AND used >= cap * ${t.pct / 100}
      RETURNING used, cap`);
    const row = (rows as unknown as { used: string; cap: string }[])[0];
    if (row) {
      await sendOrRelease(
        () =>
          sendThresholdAlert(args.orgId, {
            severity: t.severity,
            title: `GTM credits: ${t.pct}% of this month's cap used`,
            message: `${num(row.used).toLocaleString("en-US")} of ${num(row.cap).toLocaleString("en-US")} ${args.provider} credits are used or reserved this month.${t.pct >= 100 ? " Paid GTM actions are refused until the cap is raised or the month resets." : ""}`,
            // automation_alerts.source_id is a uuid; the org cap has none, and the claim column
            // already guarantees once per period. The readable key goes in metadata.
            sourceId: undefined,
            metadata: { scope: "org_cap", provider: args.provider, period: start.toISOString().slice(0, 7), threshold: t.pct },
          }),
        sql`UPDATE gtm_credit_periods SET ${sql.raw(t.column)} = NULL
            WHERE org_id = ${args.orgId} AND provider = ${args.provider} AND unit = ${unit}
              AND period_start = ${start.toISOString()}::timestamptz`
      );
      sent.push(`org:${t.pct}`);
    }

    if (args.budgetId) {
      const brows = await db.execute(sql`
        UPDATE gtm_credit_budget_periods bp SET ${sql.raw(t.column)} = now()
        FROM gtm_credit_budgets b
        WHERE bp.budget_id = b.id AND b.id = ${args.budgetId} AND bp.org_id = ${args.orgId}
          AND bp.period_start = ${start.toISOString()}::timestamptz
          AND bp.${sql.raw(t.column)} IS NULL AND b.monthly_budget > 0
          AND bp.used >= b.monthly_budget * ${t.pct / 100}
        RETURNING bp.used, b.monthly_budget, b.name`);
      const b = (brows as unknown as { used: string; monthly_budget: string; name: string | null }[])[0];
      if (b) {
        await sendOrRelease(
          () =>
            sendThresholdAlert(args.orgId, {
              severity: t.severity,
              title: `GTM credits: ${b.name ?? "a monitor"} has used ${t.pct}% of its budget`,
              message: `${num(b.used).toLocaleString("en-US")} of ${num(b.monthly_budget).toLocaleString("en-US")} credits used this month.${t.pct >= 100 ? ` Its paid checks are paused until ${monthEnd(at).toISOString().slice(0, 10)}.` : ""}`,
              sourceId: args.budgetId ?? undefined,
              metadata: { scope: "budget", budgetId: args.budgetId, period: start.toISOString().slice(0, 7), threshold: t.pct },
            }),
          sql`UPDATE gtm_credit_budget_periods SET ${sql.raw(t.column)} = NULL
              WHERE budget_id = ${args.budgetId} AND period_start = ${start.toISOString()}::timestamptz`
        );
        sent.push(`budget:${t.pct}`);
      }
    }
  }
  return { sent };
}

/**
 * Sends a claimed alert; if sending throws, releases the claim so the next spend retries,
 * rather than losing the alert for the rest of the month.
 */
async function sendOrRelease(send: () => Promise<void>, release: ReturnType<typeof sql>): Promise<void> {
  try {
    await send();
  } catch (e) {
    await db.execute(release).catch(() => {});
    throw e;
  }
}

async function sendThresholdAlert(
  orgId: string,
  alert: {
    severity: "warning" | "error";
    title: string;
    message: string;
    sourceId: string | undefined;
    metadata: Record<string, unknown>;
  }
): Promise<void> {
  const transport = await loadOrgTransportConfig(orgId);
  await dispatchAlert(
    {
      orgId,
      title: alert.title,
      message: alert.message,
      severity: alert.severity,
      sourceType: "gtm_credits",
      sourceId: alert.sourceId,
      metadata: alert.metadata,
    },
    CREDIT_ALERT_CONFIG,
    transport
  );
}
