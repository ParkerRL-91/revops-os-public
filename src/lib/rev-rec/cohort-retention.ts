import { client } from "@/lib/db";
import { roundTo } from "@/lib/forecast/engines/utils";

// ─── Types ───────────────────────────────────────────────────────

export interface CohortPeriod {
  month: number; // months since cohort start: 0, 3, 6, 9, 12
  retention: number; // 0-1+ (can exceed 1.0 for expansion)
  arr: number;
  accounts: number;
  /** Accounts that exist at this period with detail */
  accountDetails: CohortAccountDetail[];
}

export interface CohortAccountDetail {
  accountId: string;
  accountName: string;
  currentArr: number;
  startingArr: number;
  status: "retained" | "expanded" | "contracted" | "churned";
}

export interface Cohort {
  cohortLabel: string; // "Q1 2024"
  startDate: string; // "2024-01-01"
  endDate: string; // "2024-03-31"
  startingArr: number;
  startingAccounts: number;
  periods: CohortPeriod[];
}

export interface CohortRetentionResult {
  type: "revenue" | "logo";
  cohorts: Cohort[];
}

// ─── Quarter helpers ─────────────────────────────────────────────

function getQuarter(date: Date): { year: number; q: number } {
  const month = date.getMonth(); // 0-11
  const q = Math.floor(month / 3) + 1;
  return { year: date.getFullYear(), q };
}

function quarterLabel(year: number, q: number): string {
  return `Q${q} ${year}`;
}

function quarterStartDate(year: number, q: number): string {
  const month = String((q - 1) * 3 + 1).padStart(2, "0");
  return `${year}-${month}-01`;
}

function quarterEndDate(year: number, q: number): string {
  const endMonth = q * 3;
  const lastDay = new Date(year, endMonth, 0).getDate();
  return `${year}-${String(endMonth).padStart(2, "0")}-${lastDay}`;
}

// ─── Main Computation ────────────────────────────────────────────

export interface CohortRetentionFilters {
  /** HubSpot pipeline ID — restricts to deals in this pipeline only */
  pipeline?: string | null;
  /** HubSpot owner ID — restricts to deals owned by this rep only */
  owner?: string | null;
}

/**
 * Compute cohort retention analysis.
 *
 * Strategy:
 * 1. Fetch all closed-won deals grouped by account with close dates
 * 2. Determine each account's first closed-won deal → assigns to a quarter cohort
 * 3. For each cohort × month offset (M0, M3, M6, M9, M12), compute:
 *    - Revenue retention: % of original ARR still active
 *    - Logo retention: % of accounts still active
 * 4. "Active" = account has at least one closed-won deal by that date
 *    "ARR at period" = sum of annualized deal ARR (line items preferred,
 *    else deal TCV / term-in-years) for closed-won deals active at
 *    cohort_start + offset months
 */
export async function computeCohortRetention(
  orgId: string,
  type: "revenue" | "logo" = "revenue",
  filters: CohortRetentionFilters = {}
): Promise<CohortRetentionResult> {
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

  // Fetch all closed-won deals with account info, amounts, close dates, deal
  // names, and the summed ACV of associated line items (already-annual per
  // HubSpot convention).
  // deal_amount (properties->>'amount') is TCV, not ARR — only used as a
  // fallback for deals with no line items, annualized by contract term below.
  // Amounts are converted to home currency via the deal-level FX ratio
  // hs_closed_amount_in_home_currency / amount (hs_exchange_rate is blank in
  // this org).
  const allDeals = await client.unsafe<
    {
      account_id: string;
      account_name: string;
      deal_amount: string;
      line_item_arr: string | null;
      close_date: string;
      deal_name: string;
      term_months: string | null;
    }[]
  >(
    `
    SELECT
      COALESCE(
        d.properties->>'hs_company_id',
        d.properties->>'associatedcompanyid',
        d.hubspot_id
      ) AS account_id,
      COALESCE(
        c.properties->>'name',
        d.properties->>'dealname',
        'Unknown'
      ) AS account_name,
      COALESCE(NULLIF(d.properties->>'amount', '')::numeric, 0)
        * COALESCE(
            NULLIF(NULLIF(d.properties->>'hs_closed_amount_in_home_currency', '')::numeric, 0)
            / NULLIF(NULLIF(d.properties->>'amount', '')::numeric, 0),
            1
          ) AS deal_amount,
      li_sum.line_item_arr
        * COALESCE(
            NULLIF(NULLIF(d.properties->>'hs_closed_amount_in_home_currency', '')::numeric, 0)
            / NULLIF(NULLIF(d.properties->>'amount', '')::numeric, 0),
            1
          ) AS line_item_arr,
      (d.properties->>'closedate')::date AS close_date,
      COALESCE(d.properties->>'dealname', '') AS deal_name,
      NULLIF(d.properties->>'hs_term_in_months', '') AS term_months
    FROM crm_objects d
    LEFT JOIN crm_objects c
      ON c.org_id = d.org_id
      AND c.object_type = 'companies'
      AND c.hubspot_id = COALESCE(
        d.properties->>'hs_company_id',
        d.properties->>'associatedcompanyid'
      )
    LEFT JOIN (
      SELECT
        a.from_object_id AS deal_id,
        SUM(NULLIF(li.properties->>'amount', '')::numeric) AS line_item_arr
      FROM crm_associations a
      JOIN crm_objects li
        ON li.hubspot_id = a.to_object_id
        AND li.org_id = $1
        AND li.object_type = 'line_items'
      WHERE a.org_id = $1
        AND a.from_object_type = 'deals'
        AND a.to_object_type = 'line_items'
      GROUP BY a.from_object_id
    ) li_sum ON li_sum.deal_id = d.hubspot_id
    WHERE d.org_id = $1
      AND d.object_type = 'deals'
      AND (d.properties->>'hs_is_closed_won')::text = 'true'
      AND (d.properties->>'closedate') IS NOT NULL
      AND COALESCE(NULLIF(d.properties->>'amount', '')::numeric, 0) > 0${whereClause}
    ORDER BY close_date ASC
    `,
    params
  );

  if (allDeals.length === 0) {
    return { type, cohorts: [] };
  }

  // Parse deals — use local dates to avoid UTC midnight shifting
  const deals = allDeals.map((d) => {
    const parts = d.close_date.split("-").map(Number);
    const closeDate = new Date(parts[0], parts[1] - 1, parts[2]);
    // Default to a 12-month term when not specified, consistent with the
    // annualization fallback used elsewhere (e.g. arr-movement).
    const termMonths = d.term_months ? Number(d.term_months) : 12;
    const termEndDate = new Date(
      closeDate.getFullYear(),
      closeDate.getMonth() + termMonths,
      closeDate.getDate()
    );
    // ARR, not TCV: prefer the sum of associated line items (already annual
    // ACV per HubSpot convention). When a deal has no line items, annualize
    // the deal-level amount (TCV) by its contract term instead of treating
    // multi-year TCV as if it were a single year of ARR.
    const lineItemArr = d.line_item_arr ? Number(d.line_item_arr) : 0;
    const dealAmount = Number(d.deal_amount);
    const arr = lineItemArr > 0 ? lineItemArr : dealAmount / (termMonths / 12);
    return {
      accountId: d.account_id,
      accountName: d.account_name,
      amount: arr,
      closeDate,
      termEndDate,
      dealName: d.deal_name,
    };
  });

  // Step 1: Find each account's first closed-won deal date → cohort assignment
  const accountFirstDeal = new Map<string, { date: Date; name: string }>();
  for (const deal of deals) {
    const existing = accountFirstDeal.get(deal.accountId);
    if (!existing || deal.closeDate < existing.date) {
      accountFirstDeal.set(deal.accountId, {
        date: deal.closeDate,
        name: deal.accountName,
      });
    }
  }

  // Step 2: Group accounts by quarter cohort
  const cohortMap = new Map<
    string,
    {
      year: number;
      q: number;
      accounts: Map<string, { name: string; firstDealDate: Date }>;
    }
  >();

  for (const [accountId, info] of accountFirstDeal) {
    const { year, q } = getQuarter(info.date);
    const key = `${year}-Q${q}`;
    if (!cohortMap.has(key)) {
      cohortMap.set(key, { year, q, accounts: new Map() });
    }
    cohortMap.get(key)!.accounts.set(accountId, {
      name: info.name,
      firstDealDate: info.date,
    });
  }

  // Step 3: Pre-index deals by account for fast lookup
  const dealsByAccount = new Map<
    string,
    { amount: number; closeDate: Date; termEndDate: Date }[]
  >();
  for (const deal of deals) {
    if (!dealsByAccount.has(deal.accountId)) {
      dealsByAccount.set(deal.accountId, []);
    }
    dealsByAccount.get(deal.accountId)!.push({
      amount: deal.amount,
      closeDate: deal.closeDate,
      termEndDate: deal.termEndDate,
    });
  }

  // Step 4: For each cohort, compute retention at M0, M3, M6, M9, M12
  const offsets = [0, 3, 6, 9, 12];
  const now = new Date();
  const cohorts: Cohort[] = [];

  // Sort cohorts chronologically
  const sortedCohortKeys = Array.from(cohortMap.keys()).sort();

  for (const key of sortedCohortKeys) {
    const cohortData = cohortMap.get(key)!;
    const { year, q, accounts } = cohortData;
    const cohortStartStr = quarterStartDate(year, q);
    const cohortEndStr = quarterEndDate(year, q);
    // Parse as local time to avoid UTC midnight shifting to previous day
    const cohortStart = new Date(year, (q - 1) * 3, 1);

    // Starting ARR: sum of all closed-won deals for cohort accounts
    // with close date within the cohort quarter
    let startingArr = 0;
    const accountStartingArr = new Map<string, number>();

    for (const [accountId] of accounts) {
      const accountDeals = dealsByAccount.get(accountId) ?? [];
      // Starting ARR = first closed-won deal amount (the deal that put them in this cohort)
      // Plus any other deals closed in the same quarter
      let arr = 0;
      for (const deal of accountDeals) {
        const { year: dy, q: dq } = getQuarter(deal.closeDate);
        if (dy === year && dq === q) {
          arr += deal.amount;
        }
      }
      accountStartingArr.set(accountId, arr);
      startingArr += arr;
    }

    if (startingArr === 0 && accounts.size === 0) continue;

    const periods: CohortPeriod[] = [];

    for (const offset of offsets) {
      // The cutoff date: cohort start + offset months
      const cutoffDate = new Date(
        cohortStart.getFullYear(),
        cohortStart.getMonth() + offset + 3, // +3 because M0 = end of cohort quarter
        0 // last day of previous month = end of the target month
      );

      // Don't compute periods in the future
      if (cutoffDate > now) break;

      let periodArr = 0;
      let periodAccounts = 0;
      const accountDetails: CohortAccountDetail[] = [];

      for (const [accountId, accountInfo] of accounts) {
        const accountDeals = dealsByAccount.get(accountId) ?? [];
        const startArr = accountStartingArr.get(accountId) ?? 0;

        // Sum only deals whose term is active (closed by cutoff, not yet expired)
        let currentArr = 0;
        for (const deal of accountDeals) {
          if (deal.closeDate <= cutoffDate && deal.termEndDate >= cutoffDate) {
            currentArr += deal.amount;
          }
        }

        let status: CohortAccountDetail["status"];
        if (currentArr <= 0) {
          status = "churned";
        } else if (currentArr > startArr * 1.01) {
          status = "expanded";
          periodAccounts++;
        } else if (currentArr < startArr * 0.99) {
          status = "contracted";
          periodAccounts++;
        } else {
          status = "retained";
          periodAccounts++;
        }

        periodArr += currentArr;

        accountDetails.push({
          accountId,
          accountName: accountInfo.name,
          currentArr: roundTo(currentArr, 2),
          startingArr: roundTo(startArr, 2),
          status,
        });
      }

      const retention =
        type === "revenue"
          ? startingArr > 0
            ? periodArr / startingArr
            : 0
          : accounts.size > 0
            ? periodAccounts / accounts.size
            : 0;

      periods.push({
        month: offset,
        retention: roundTo(retention, 4),
        arr: roundTo(periodArr, 2),
        accounts: periodAccounts,
        accountDetails,
      });
    }

    // Only include cohorts that have at least M0
    if (periods.length > 0) {
      cohorts.push({
        cohortLabel: quarterLabel(year, q),
        startDate: cohortStartStr,
        endDate: cohortEndStr,
        startingArr: roundTo(startingArr, 2),
        startingAccounts: accounts.size,
        periods,
      });
    }
  }

  return { type, cohorts };
}
