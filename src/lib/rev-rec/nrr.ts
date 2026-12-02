import { client } from "@/lib/db";
import { roundTo } from "@/lib/forecast/engines/utils";

// ─── Types ───────────────────────────────────────────────────────

export interface NRRResult {
  nrr: number; // e.g. 1.08 = 108%
  grr: number; // e.g. 0.95 = 95%
  logoRetention: number; // e.g. 0.92 = 92%
  startingArr: number;
  currentArr: number;
  expansion: number;
  contraction: number;
  churn: number;
  /** ARR from accounts whose billing lapsed but have an open renewal deal in-flight */
  pendingArr: number;
  /** Number of accounts in pending renewal state */
  pendingAccounts: number;
  cohortSize: number;
  activeAccounts: number;
  periodMonths: number;
  trend: NRRTrendPoint[];
}

export interface NRRTrendPoint {
  month: string; // "2025-04"
  nrr: number;
  grr: number;
}

export type AccountHealthStatus =
  | "expansion"
  | "retained"
  | "contraction"
  | "pending_renewal"
  | "churned";

export interface AccountHealthRow {
  accountId: string;
  accountName: string;
  status: AccountHealthStatus;
  startingArr: number;
  currentArr: number;
  arrDelta: number;
  hasOpenRenewalDeal: boolean;
  /** Composite health score 0-100. See computeAccountHealth() for methodology. */
  healthScore: number;
}

export interface AccountHealthResult {
  periodMonths: number;
  accounts: AccountHealthRow[];
}

// ─── Shared Per-Account Cohort Extraction ────────────────────────

interface AccountCohortRow {
  accountId: string;
  accountName: string;
  arrStart: number;
  arrNow: number;
  hasOpenRenewalDeal: boolean;
}

export interface NRRFilters {
  /** HubSpot pipeline ID — restricts to deals in this pipeline only */
  pipeline?: string | null;
  /** HubSpot owner ID — restricts to deals owned by this rep only */
  owner?: string | null;
}

/**
 * Fetches the same billing-window line-item cohort computeNRR() uses and
 * classifies each account into expansion/contraction/churn/pending-renewal,
 * with an account name attached. This is the single source of truth for
 * per-account NRR classification — computeNRR() aggregates this, and
 * computeAccountHealth() (account-health page) reports it per-account.
 */
async function fetchAccountCohort(
  orgId: string,
  periodMonths: number,
  filters: NRRFilters = {}
): Promise<AccountCohortRow[]> {
  const now = new Date();
  const periodStart = new Date(
    now.getFullYear(),
    now.getMonth() - periodMonths,
    1
  );

  const tStart = periodStart.toISOString().slice(0, 10);
  const tNow = now.toISOString().slice(0, 10);

  const params: (string | number)[] = [orgId];
  const extraWhere: string[] = [];
  let paramIdx = 2;

  if (filters.pipeline) {
    extraWhere.push(`d.properties->>'pipeline' = $${paramIdx}`);
    params.push(filters.pipeline);
    paramIdx++;
  }

  if (filters.owner) {
    extraWhere.push(`d.properties->>'hubspot_owner_id' = $${paramIdx}`);
    params.push(filters.owner);
    paramIdx++;
  }

  const whereClause =
    extraWhere.length > 0 ? " AND " + extraWhere.join(" AND ") : "";

  // Line-item ACV is converted to home currency via the deal-level FX ratio
  // hs_closed_amount_in_home_currency / amount (hs_exchange_rate is blank in
  // this org).
  const rows = await client.unsafe<
    {
      account_id: string;
      account_name: string;
      amount: string;
      term_months: string;
      billing_start: string;
      end_date: string;
    }[]
  >(
    `
    SELECT
      COALESCE(
        d.properties->>'hs_company_id',
        d.properties->>'associatedcompanyid',
        (SELECT ca.to_object_id FROM crm_associations ca
         WHERE ca.org_id = $1
           AND ca.from_object_id = d.hubspot_id
           AND ca.from_object_type = 'deals'
           AND ca.to_object_type = 'companies'
         LIMIT 1),
        d.hubspot_id::text
      )                                                          AS account_id,
      COALESCE(c.properties->>'name', d.properties->>'dealname', 'Unknown') AS account_name,
      NULLIF(li.properties->>'amount', '')::numeric
        * COALESCE(
            NULLIF(NULLIF(d.properties->>'hs_closed_amount_in_home_currency', '')::numeric, 0)
            / NULLIF(NULLIF(d.properties->>'amount', '')::numeric, 0),
            1
          )                                                      AS amount,
      NULLIF(li.properties->>'hs_term_in_months', '')::int       AS term_months,
      (li.properties->>'hs_recurring_billing_start_date')::date  AS billing_start,
      (
        (li.properties->>'hs_recurring_billing_start_date')::date
        + (NULLIF(li.properties->>'hs_term_in_months','')::int || ' months')::interval
      )::date                                                    AS end_date
    FROM crm_associations a
    JOIN crm_objects d
      ON d.hubspot_id = a.from_object_id
      AND d.org_id = $1
      AND d.object_type = 'deals'
    JOIN crm_objects li
      ON li.hubspot_id = a.to_object_id
      AND li.org_id = $1
      AND li.object_type = 'line_items'
    LEFT JOIN crm_objects c
      ON c.org_id = $1
      AND c.object_type = 'companies'
      AND c.hubspot_id = COALESCE(
        d.properties->>'hs_company_id',
        d.properties->>'associatedcompanyid'
      )
    WHERE a.org_id = $1
      AND a.from_object_type = 'deals'
      AND a.to_object_type = 'line_items'
      AND (d.properties->>'hs_is_closed_won') = 'true'
      AND NULLIF(li.properties->>'amount', '')::numeric > 0
      AND li.properties->>'hs_recurring_billing_start_date' IS NOT NULL
      AND NULLIF(li.properties->>'hs_term_in_months', '')::int > 1${whereClause}
    `,
    params
  );

  if (rows.length === 0) return [];

  const accounts = new Map<
    string,
    { accountName: string; arrStart: number; arrNow: number }
  >();

  for (const r of rows) {
    const billingStart = new Date(r.billing_start);
    const endDate = new Date(r.end_date);
    const periodStartDate = new Date(tStart);
    const nowDate = new Date(tNow);
    const amount = Number(r.amount);

    if (!accounts.has(r.account_id)) {
      accounts.set(r.account_id, {
        accountName: r.account_name,
        arrStart: 0,
        arrNow: 0,
      });
    }
    const acct = accounts.get(r.account_id)!;

    if (billingStart <= periodStartDate && endDate > periodStartDate) {
      acct.arrStart += amount;
    }
    if (billingStart <= nowDate && endDate > nowDate) {
      acct.arrNow += amount;
    }
  }

  // Cohort = accounts with ARR at period start
  const cohort = Array.from(accounts.entries()).filter(
    ([, a]) => a.arrStart > 0
  );

  if (cohort.length === 0) return [];

  const lapsedAccountIds = cohort
    .filter(([, a]) => a.arrNow <= 0)
    .map(([id]) => id);

  const accountsWithOpenDeals = await fetchAccountsWithOpenRenewalDeals(
    orgId,
    lapsedAccountIds
  );

  return cohort.map(([accountId, a]) => ({
    accountId,
    accountName: a.accountName,
    arrStart: a.arrStart,
    arrNow: a.arrNow,
    hasOpenRenewalDeal: accountsWithOpenDeals.has(accountId),
  }));
}

async function fetchAccountsWithOpenRenewalDeals(
  orgId: string,
  lapsedAccountIds: string[]
): Promise<Set<string>> {
  const accountsWithOpenDeals = new Set<string>();
  if (lapsedAccountIds.length === 0) return accountsWithOpenDeals;

  const openDealRows = await client.unsafe<{ account_id: string }[]>(
    `
    SELECT DISTINCT
      COALESCE(
        d.properties->>'hs_company_id',
        d.properties->>'associatedcompanyid',
        (SELECT ca2.to_object_id FROM crm_associations ca2
         WHERE ca2.org_id = $1
           AND ca2.from_object_id = d.hubspot_id
           AND ca2.from_object_type = 'deals'
           AND ca2.to_object_type = 'companies'
         LIMIT 1),
        d.hubspot_id::text
      ) AS account_id
    FROM crm_objects d
    WHERE d.org_id = $1
      AND d.object_type = 'deals'
      AND (d.properties->>'hs_is_closed' IS DISTINCT FROM 'true')
      AND COALESCE(
        d.properties->>'hs_company_id',
        d.properties->>'associatedcompanyid',
        (SELECT ca2.to_object_id FROM crm_associations ca2
         WHERE ca2.org_id = $1
           AND ca2.from_object_id = d.hubspot_id
           AND ca2.from_object_type = 'deals'
           AND ca2.to_object_type = 'companies'
         LIMIT 1),
        d.hubspot_id::text
      ) = ANY($2)
    `,
    [orgId, lapsedAccountIds]
  );
  for (const row of openDealRows) {
    accountsWithOpenDeals.add(row.account_id);
  }
  return accountsWithOpenDeals;
}

/**
 * Classify a single account's cohort row into an AccountHealthStatus and
 * derive a 0-100 composite health score.
 *
 * Score methodology:
 * - Churned: 0 (no active billing, no open renewal deal)
 * - Pending renewal: 50 (billing lapsed but a renewal deal is in-flight)
 * - Otherwise: 60 base (retained) + up to 40 points scaled by ARR growth
 *   ratio (currentArr / startingArr), capped at 100. Contraction pulls the
 *   score below 60 proportionally, floored at 10 so it's still distinguishable
 *   from churn.
 */
function classifyAccount(row: AccountCohortRow): AccountHealthRow {
  const arrDelta = row.arrNow - row.arrStart;

  let status: AccountHealthStatus;
  let healthScore: number;

  if (row.arrNow <= 0) {
    if (row.hasOpenRenewalDeal) {
      status = "pending_renewal";
      healthScore = 50;
    } else {
      status = "churned";
      healthScore = 0;
    }
  } else if (row.arrNow > row.arrStart) {
    status = "expansion";
    const growthRatio = row.arrStart > 0 ? row.arrNow / row.arrStart : 2;
    healthScore = Math.min(100, roundTo(60 + Math.min(growthRatio - 1, 1) * 40, 0));
  } else if (row.arrNow < row.arrStart) {
    status = "contraction";
    const shrinkRatio = row.arrStart > 0 ? row.arrNow / row.arrStart : 0;
    healthScore = Math.max(10, roundTo(shrinkRatio * 60, 0));
  } else {
    status = "retained";
    healthScore = 60;
  }

  return {
    accountId: row.accountId,
    accountName: row.accountName,
    status,
    startingArr: roundTo(row.arrStart, 2),
    currentArr: roundTo(row.arrNow, 2),
    arrDelta: roundTo(arrDelta, 2),
    hasOpenRenewalDeal: row.hasOpenRenewalDeal,
    healthScore,
  };
}

/**
 * Compute per-account health scoring and renewal/expansion/churn
 * classification using the same billing-window cohort data as computeNRR().
 * This is the account-health page's data source — no parallel NRR math.
 */
export async function computeAccountHealth(
  orgId: string,
  periodMonths: number = 12,
  filters: NRRFilters = {}
): Promise<AccountHealthResult> {
  const cohort = await fetchAccountCohort(orgId, periodMonths, filters);
  const accounts = cohort
    .map(classifyAccount)
    .sort((a, b) => a.healthScore - b.healthScore);

  return { periodMonths, accounts };
}

// ─── Main Computation ────────────────────────────────────────────

/**
 * Compute NRR, GRR, and logo retention using line item billing windows.
 *
 * Strategy:
 * 1. Fetch all line items linked to closed-won deals that have billing
 *    start dates and term lengths (i.e. recurring subscriptions).
 * 2. A subscription is "active" at date T if:
 *      billing_start <= T  AND  billing_start + term_months > T
 * 3. Cohort = accounts with active ARR at period_start.
 * 4. Compare active ARR for those accounts at period_end.
 * 5. Decompose delta into expansion, contraction, churn.
 *
 * This approach correctly handles subscription lapses as churn and
 * new subscriptions for existing accounts as expansion.
 */
export async function computeNRR(
  orgId: string,
  periodMonths: number = 12,
  filters: NRRFilters = {}
): Promise<NRRResult> {
  const cohort = await fetchAccountCohort(orgId, periodMonths, filters);

  if (cohort.length === 0) {
    return emptyResult(periodMonths);
  }

  let startingArr = 0;
  let expansion = 0;
  let contraction = 0;
  let churn = 0;
  let pendingArr = 0;
  let pendingAccounts = 0;
  let activeAccounts = 0;

  for (const a of cohort) {
    startingArr += a.arrStart;

    if (a.arrNow <= 0) {
      if (a.hasOpenRenewalDeal) {
        // Billing lapsed but open renewal deal exists — pending, not churned.
        // Count as retained at starting ARR for GRR/NRR (no expansion/contraction yet).
        activeAccounts++;
        pendingAccounts++;
        pendingArr += a.arrStart;
      } else {
        churn += a.arrStart;
      }
    } else {
      activeAccounts++;
      if (a.arrNow > a.arrStart) {
        expansion += a.arrNow - a.arrStart;
      } else if (a.arrNow < a.arrStart) {
        contraction += a.arrStart - a.arrNow;
      }
    }
  }

  const currentArr = startingArr + expansion - contraction - churn;
  const nrr = startingArr > 0 ? currentArr / startingArr : 0;
  const grr =
    startingArr > 0
      ? Math.max(0, (startingArr - contraction - churn) / startingArr)
      : 0;
  const logoRetention =
    cohort.length > 0 ? activeAccounts / cohort.length : 0;

  // Monthly trend
  const trend = await computeTrend(orgId, Math.min(periodMonths, 12), filters);

  return {
    nrr: roundTo(nrr, 4),
    grr: roundTo(grr, 4),
    logoRetention: roundTo(logoRetention, 4),
    startingArr: roundTo(startingArr, 2),
    currentArr: roundTo(currentArr, 2),
    expansion: roundTo(expansion, 2),
    contraction: roundTo(contraction, 2),
    churn: roundTo(churn, 2),
    pendingArr: roundTo(pendingArr, 2),
    pendingAccounts,
    cohortSize: cohort.length,
    activeAccounts,
    periodMonths,
    trend,
  };
}

// ─── Monthly Trend ───────────────────────────────────────────────

/**
 * Compute NRR/GRR for each of the last N months using billing window data.
 * Single query, all computation in-memory.
 */
async function computeTrend(
  orgId: string,
  trendMonths: number,
  filters: NRRFilters = {}
): Promise<NRRTrendPoint[]> {
  const params: (string | number)[] = [orgId];
  const extraWhere: string[] = [];
  let paramIdx = 2;

  if (filters.pipeline) {
    extraWhere.push(`d.properties->>'pipeline' = $${paramIdx}`);
    params.push(filters.pipeline);
    paramIdx++;
  }

  if (filters.owner) {
    extraWhere.push(`d.properties->>'hubspot_owner_id' = $${paramIdx}`);
    params.push(filters.owner);
    paramIdx++;
  }

  const whereClause =
    extraWhere.length > 0 ? " AND " + extraWhere.join(" AND ") : "";

  const allRows = await client.unsafe<
    {
      account_id: string;
      amount: string;
      billing_start: string;
      end_date: string;
    }[]
  >(
    `
    SELECT
      COALESCE(
        d.properties->>'hs_company_id',
        d.properties->>'associatedcompanyid',
        (SELECT ca.to_object_id FROM crm_associations ca
         WHERE ca.org_id = $1
           AND ca.from_object_id = d.hubspot_id
           AND ca.from_object_type = 'deals'
           AND ca.to_object_type = 'companies'
         LIMIT 1),
        d.hubspot_id::text
      )                                                          AS account_id,
      NULLIF(li.properties->>'amount', '')::numeric
        * COALESCE(
            NULLIF(NULLIF(d.properties->>'hs_closed_amount_in_home_currency', '')::numeric, 0)
            / NULLIF(NULLIF(d.properties->>'amount', '')::numeric, 0),
            1
          )                                                      AS amount,
      (li.properties->>'hs_recurring_billing_start_date')::date  AS billing_start,
      (
        (li.properties->>'hs_recurring_billing_start_date')::date
        + (NULLIF(li.properties->>'hs_term_in_months','')::int || ' months')::interval
      )::date                                                    AS end_date
    FROM crm_associations a
    JOIN crm_objects d
      ON d.hubspot_id = a.from_object_id
      AND d.org_id = $1
      AND d.object_type = 'deals'
    JOIN crm_objects li
      ON li.hubspot_id = a.to_object_id
      AND li.org_id = $1
      AND li.object_type = 'line_items'
    WHERE a.org_id = $1
      AND a.from_object_type = 'deals'
      AND a.to_object_type = 'line_items'
      AND (d.properties->>'hs_is_closed_won') = 'true'
      AND NULLIF(li.properties->>'amount', '')::numeric > 0
      AND li.properties->>'hs_recurring_billing_start_date' IS NOT NULL
      AND NULLIF(li.properties->>'hs_term_in_months', '')::int > 1${whereClause}
    `,
    params
  );

  if (allRows.length === 0) return [];

  const items = allRows.map((r) => ({
    accountId: r.account_id,
    amount: Number(r.amount),
    billingStart: new Date(r.billing_start),
    endDate: new Date(r.end_date),
  }));

  const trend: NRRTrendPoint[] = [];
  const now = new Date();

  for (let i = trendMonths - 1; i >= 0; i--) {
    const tEnd = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const tStartWindow = new Date(
      tEnd.getFullYear(),
      tEnd.getMonth() - 12,
      1
    );

    // Active ARR per account at tStartWindow and tEnd
    const atStart = new Map<string, number>();
    const atEnd = new Map<string, number>();

    for (const item of items) {
      if (item.billingStart <= tStartWindow && item.endDate > tStartWindow) {
        atStart.set(
          item.accountId,
          (atStart.get(item.accountId) ?? 0) + item.amount
        );
      }
      if (item.billingStart <= tEnd && item.endDate > tEnd) {
        atEnd.set(
          item.accountId,
          (atEnd.get(item.accountId) ?? 0) + item.amount
        );
      }
    }

    // Cohort = accounts active at tStartWindow
    let sArr = 0;
    let exp = 0;
    let con = 0;
    let ch = 0;

    for (const [accountId, startArr] of atStart) {
      sArr += startArr;
      const curArr = atEnd.get(accountId) ?? 0;
      if (curArr <= 0) {
        ch += startArr;
      } else if (curArr > startArr) {
        exp += curArr - startArr;
      } else if (curArr < startArr) {
        con += startArr - curArr;
      }
    }

    const nrr = sArr > 0 ? (sArr + exp - con - ch) / sArr : 0;
    const grr = sArr > 0 ? Math.max(0, (sArr - con - ch) / sArr) : 0;
    const month = `${tEnd.getFullYear()}-${String(tEnd.getMonth() + 1).padStart(2, "0")}`;

    trend.push({
      month,
      nrr: roundTo(nrr, 4),
      grr: roundTo(grr, 4),
    });
  }

  return trend;
}

// ─── Empty Result ────────────────────────────────────────────────

function emptyResult(periodMonths: number): NRRResult {
  return {
    nrr: 0,
    grr: 0,
    logoRetention: 0,
    startingArr: 0,
    currentArr: 0,
    expansion: 0,
    contraction: 0,
    churn: 0,
    pendingArr: 0,
    pendingAccounts: 0,
    cohortSize: 0,
    activeAccounts: 0,
    periodMonths,
    trend: [],
  };
}
