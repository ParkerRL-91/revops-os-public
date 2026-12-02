import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client, db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import {
  computeStraightLineSchedule,
  parseBillingPeriodMonths,
  resolveRecognitionMethod,
  resolveRecognitionPolicy,
  type RevRecSchedule,
} from "@/lib/rev-rec/engine";
import { normalizeProbability } from "@/lib/forecast/resolver";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { DEFAULT_ORG_SETTINGS } from "@/lib/fiscal";
import { getOrgConfigSection } from "@/lib/config/registry";
import { resolveEffectiveStartWithBasis } from "@/lib/subscriptions/mrr-engine";

/**
 * POST /api/rev-rec/generate
 *
 * Generate revenue recognition schedules from closed-won deals and their
 * associated line items. Uses local crm_associations table (populated by sync).
 *
 * For each line item:
 *   - ACV = line item amount (already annual in HubSpot)
 *   - FX  = deal's hs_closed_amount_in_home_currency / deal amount (HubSpot resolves
 *           "home currency" from the portal's own currency setting, independent of
 *           this app's Settings → Default Currency)
 *   - TCV in home currency = ACV × FX × (billingPeriodMonths / 12)
 *   - Recognized monthly = TCV_home / billingPeriodMonths = ACV × FX / 12
 *   - One-time items: full amount recognized in close month
 *
 * Includes ALL products (subscription + one-time + discounts).
 */
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json(
      { error: "Only admins can generate rev-rec schedules" },
      { status: 403 }
    );
  }

  let body: { mode?: string } = {};
  try { body = await request.json(); } catch { /* empty body ok */ }

  const includeProjected = body.mode === "all";

  try {
    // Fallback currency for deals with no HubSpot currency_code, sourced from
    // Settings → General → Default Currency rather than a hardcoded assumption.
    const org = await db.query.organizations.findFirst({
      where: eq(schema.organizations.id, ctx.orgId),
    });
    const orgConfig = (org?.orgConfig as Record<string, unknown>) ?? {};
    const orgSettings = (orgConfig.orgSettings as { defaultCurrency?: string }) ?? {};
    const defaultCurrency: string =
      orgSettings.defaultCurrency ?? DEFAULT_ORG_SETTINGS.defaultCurrency;

    // Recognition method: org's configured default resolved against the
    // three built-ins first, then a named custom curve.
    // Unset config resolves to "straight_line" exactly as before.
    const revRecConfig = await getOrgConfigSection(ctx.orgId, "revRec");
    const resolvedMethod = resolveRecognitionMethod(revRecConfig);

    // term/start/proration/rounding/as-of knobs, each
    // defaulted to today's hardcoded behavior (see registry.ts comments).
    const termResolution = revRecConfig.termResolution;
    const startBasisOverride = revRecConfig.startBasis;
    const prorationOption = revRecConfig.proration.enabled ? revRecConfig.proration : undefined;
    const remainderPlacement = revRecConfig.rounding.remainderPlacement;
    const asOfDate = revRecConfig.asOf ? new Date(revRecConfig.asOf) : undefined;

    // Closed periods: a schedule with any allocation
    // month inside a closed period is skipped entirely rather than
    // rewritten, so a prior close can never be silently overwritten by a
    // later regeneration. An org with no closed periods (the default)
    // matches today's unconditional-rewrite behavior exactly.
    const lockedPeriodRows = await client.unsafe(
      `SELECT period FROM rev_rec_period_locks WHERE org_id = $1`,
      [ctx.orgId]
    );
    const lockedPeriods = new Set(lockedPeriodRows.map((r) => String(r.period)));
    let blockedByPeriodLock = 0;

    // ── 1. Get deals from local DB ──
    const closedDeals = await client.unsafe(
      `SELECT hubspot_id,
              properties->>'dealname'                          AS dealname,
              properties->>'amount'                           AS deal_amount,
              properties->>'hs_closed_amount_in_home_currency' AS deal_amount_home_currency,
              properties->>'closedate'                         AS closedate,
              properties->>'hubspot_owner_id'                  AS owner_id,
              properties->>'hs_is_closed_won'                  AS is_closed_won,
              properties->>'dealstage'                         AS dealstage,
              properties->>'hs_deal_stage_probability'         AS probability,
              properties->>'deal_currency_code'                AS currency_code
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'deals'
         AND properties->>'hs_is_closed_won' = 'true'
       ORDER BY properties->>'closedate' DESC`,
      [ctx.orgId]
    );

    let openDeals: Array<Record<string, unknown>> = [];
    if (includeProjected) {
      await client.unsafe(
        `DELETE FROM rev_rec_schedules WHERE org_id = $1 AND status = 'projected'`,
        [ctx.orgId]
      );

      openDeals = await client.unsafe(
        `SELECT hubspot_id,
                properties->>'dealname'                          AS dealname,
                properties->>'amount'                           AS deal_amount,
                properties->>'hs_closed_amount_in_home_currency' AS deal_amount_home_currency,
                properties->>'closedate'                         AS closedate,
                properties->>'hubspot_owner_id'                  AS owner_id,
                properties->>'hs_is_closed_won'                  AS is_closed_won,
                properties->>'dealstage'                         AS dealstage,
                properties->>'hs_deal_stage_probability'         AS probability,
                properties->>'deal_currency_code'                AS currency_code
         FROM crm_objects
         WHERE org_id = $1
           AND object_type = 'deals'
           AND (properties->>'hs_is_closed_won' IS NULL
                OR properties->>'hs_is_closed_won' != 'true')
           AND NULLIF(properties->>'hs_deal_stage_probability', '')::numeric > 0
           AND NULLIF(properties->>'amount', '')::numeric > 0
         ORDER BY properties->>'closedate' DESC`,
        [ctx.orgId]
      );
    }

    const deals = [...closedDeals, ...openDeals];
    if (deals.length === 0) {
      return NextResponse.json({
        message: "No deals found",
        generated: 0,
        dealsProcessed: 0,
        totalAmount: 0,
      });
    }

    // ── 2. Get associations from local crm_associations table ──
    const assocRows = await client.unsafe(
      `SELECT from_object_id AS deal_id, to_object_id AS li_id
       FROM crm_associations
       WHERE org_id = $1
         AND from_object_type = 'deals'
         AND to_object_type = 'line_items'`,
      [ctx.orgId]
    );

    const dealToLineItems = new Map<string, string[]>();
    const allLineItemIds = new Set<string>();
    for (const row of assocRows) {
      const dealId = String(row.deal_id);
      const liId = String(row.li_id);
      if (!dealToLineItems.has(dealId)) dealToLineItems.set(dealId, []);
      dealToLineItems.get(dealId)!.push(liId);
      allLineItemIds.add(liId);
    }

    // ── 3. Get all line items from local DB ──
    const lineItemMap = new Map<string, Record<string, string | null>>();
    if (allLineItemIds.size > 0) {
      const lineItemIds = Array.from(allLineItemIds);
      for (let i = 0; i < lineItemIds.length; i += 500) {
        const chunk = lineItemIds.slice(i, i + 500);
        const placeholders = chunk.map((_, idx) => `$${idx + 2}`).join(",");
        const rows = await client.unsafe(
          `SELECT hubspot_id, properties
           FROM crm_objects
           WHERE org_id = $1
             AND object_type = 'line_items'
             AND hubspot_id IN (${placeholders})`,
          [ctx.orgId, ...chunk]
        );
        for (const row of rows) {
          lineItemMap.set(
            String(row.hubspot_id),
            row.properties as Record<string, string | null>
          );
        }
      }
    }

    // ── 4. Generate schedules ──
    let generated = 0;
    let totalAmount = 0;
    const now = new Date();

    for (const deal of deals) {
      const dealId = String(deal.hubspot_id);
      const dealName = String(deal.dealname || `Deal ${dealId}`);
      const dealCloseDate = deal.closedate
        ? new Date(String(deal.closedate))
        : now;
      const ownerId = deal.owner_id ? String(deal.owner_id) : null;

      // FX rate: derive from hs_closed_amount_in_home_currency / amount
      const dealAmount = Number(deal.deal_amount) || 0;
      const dealAmountHomeCurrency = Number(deal.deal_amount_home_currency) || 0;
      const fxRate =
        dealAmount > 0 && dealAmountHomeCurrency > 0
          ? dealAmountHomeCurrency / dealAmount
          : 1;

      const isClosedWon = String(deal.is_closed_won) === "true";
      const scheduleStatus = isClosedWon ? "active" : "projected";
      const rawProbability = isClosedWon ? 100 : Number(deal.probability) || 0;
      const probability = isClosedWon ? 100 : normalizeProbability(rawProbability);
      if (!isClosedWon && probability <= 0) continue;
      const weightMultiplier = probability / 100;

      // The schedule's company label is the deal name as synced from HubSpot.
      const company = dealName;

      const lineItemIds = dealToLineItems.get(dealId) || [];

      if (lineItemIds.length === 0) {
        // No line items — use deal-level amount (one-time recognition)
        const rawAmount = dealAmount;
        if (rawAmount <= 0) continue;
        const amount = rawAmount * fxRate * weightMultiplier;

        // a policy scoped to deal fields (e.g. dealtype)
        // overrides the resolved default method; no match/no policies falls
        // through to resolvedMethod exactly as before policies existed.
        const dealPolicy = resolveRecognitionPolicy(
          revRecConfig.policies,
          deal as Record<string, unknown>,
          resolvedMethod.method
        );
        const dealMethod =
          dealPolicy.policyId !== null
            ? resolveRecognitionMethod(revRecConfig, dealPolicy.method)
            : resolvedMethod;

        const startDate = startBasisOverride
          ? resolveEffectiveStartWithBasis(dealCloseDate, null, startBasisOverride)
          : dealCloseDate;

        const schedule = computeStraightLineSchedule({
          totalAmount: amount,
          startDate,
          durationMonths: termResolution?.defaultTermMonths ?? 1,
          method: dealMethod.method,
          curveWeights: dealMethod.curveWeights,
          remainderPlacement,
          asOfDate,
          proration: prorationOption,
        });

        if (scheduleBlockedByPeriodLock(schedule, lockedPeriods)) {
          blockedByPeriodLock++;
          continue;
        }

        await upsertSchedule(ctx.orgId, {
          dealHubspotId: dealId,
          dealName: isClosedWon ? dealName : `${dealName} (${probability}%)`,
          lineItemHubspotId: null,
          lineItemName: null,
          owner: ownerId,
          company,
          totalAmount: amount,
          currency: String(deal.currency_code || defaultCurrency),
          startDate,
          durationMonths: termResolution?.defaultTermMonths ?? 1,
          monthlySchedule: schedule.allocations,
          status: scheduleStatus,
          recognitionMethod: dealMethod.method,
        });

        generated++;
        totalAmount += amount;
        continue;
      }

      // Process each line item — ALL products, including negatives
      for (const liId of lineItemIds) {
        const props = lineItemMap.get(liId);
        if (!props) continue;

        const acv = parseFloat(props.amount ?? "0") || 0;
        if (acv === 0) continue; // Skip zero-amount items

        // Determine billing period (term). 
        // termResolution.defaultTermMonths only applies when the line item
        // itself carries no term/billing period (today's `?? 1` fallback);
        // termCapMonths clamps whatever term was resolved, matching
        // ArrConfig's existing term-cap semantics.
        let durationMonths: number;
        const termStr = props.hs_term_in_months;
        if (termStr) {
          durationMonths = parseInt(termStr, 10) || 1;
        } else {
          durationMonths =
            parseBillingPeriodMonths(props.hs_recurring_billing_period) ??
            termResolution?.defaultTermMonths ??
            1;
        }
        if (termResolution && durationMonths > termResolution.termCapMonths) {
          durationMonths = termResolution.termCapMonths;
        }

        // TCV in USD = ACV × FX × (billingPeriodMonths / 12)
        // For P12M: TCV = ACV × FX (1 year)
        // For P36M: TCV = ACV × FX × 3 (3 years)
        // For one-time (1 month): TCV = ACV × FX (full amount, recognized immediately)
        const isRecurring = durationMonths > 1;
        const tcvCad = isRecurring
          ? acv * fxRate * (durationMonths / 12)
          : acv * fxRate;
        const amount = tcvCad * weightMultiplier;

        // Start date: line item billing_start → deal effective start (first
        // of next month) — unchanged unless startBasis is explicitly
        // configured, in which case
        // resolveEffectiveStartWithBasis (shared with ARR/MRR) takes over.
        let startDate: Date;
        const liStartStr = props.hs_recurring_billing_start_date ?? null;
        if (startBasisOverride) {
          startDate = resolveEffectiveStartWithBasis(dealCloseDate, liStartStr, startBasisOverride);
        } else if (liStartStr) {
          const parsed = new Date(liStartStr);
          startDate = isNaN(parsed.getTime()) ? dealCloseDate : parsed;
        } else {
          // First of next month after close date (matching subscriptions engine)
          const cd = dealCloseDate;
          startDate = new Date(
            Date.UTC(cd.getUTCFullYear(), cd.getUTCMonth() + 1, 1)
          );
        }

        // a policy scoped to line-item/deal fields
        // overrides the resolved default method; no match/no policies falls
        // through to resolvedMethod exactly as before policies existed.
        const liPolicy = resolveRecognitionPolicy(
          revRecConfig.policies,
          { ...(deal as Record<string, unknown>), ...props },
          resolvedMethod.method
        );
        const liMethod =
          liPolicy.policyId !== null
            ? resolveRecognitionMethod(revRecConfig, liPolicy.method)
            : resolvedMethod;

        const schedule = computeStraightLineSchedule({
          totalAmount: Math.abs(amount),
          startDate,
          durationMonths,
          method: liMethod.method,
          curveWeights: liMethod.curveWeights,
          remainderPlacement,
          asOfDate,
          proration: prorationOption,
        });

        if (scheduleBlockedByPeriodLock(schedule, lockedPeriods)) {
          blockedByPeriodLock++;
          continue;
        }

        // For negative amounts (discounts), negate the allocations
        const adjustedAllocations =
          amount < 0
            ? schedule.allocations.map((a) => ({
                ...a,
                amount: -a.amount,
                cumulative: -a.cumulative,
              }))
            : schedule.allocations;

        await upsertSchedule(ctx.orgId, {
          dealHubspotId: dealId,
          dealName: isClosedWon ? dealName : `${dealName} (${probability}%)`,
          lineItemHubspotId: liId,
          lineItemName: props.name || `Line Item ${liId}`,
          owner: ownerId,
          company,
          totalAmount: amount,
          currency: String(deal.currency_code || defaultCurrency),
          startDate,
          durationMonths,
          monthlySchedule: adjustedAllocations,
          status: scheduleStatus,
          recognitionMethod: liMethod.method,
        });

        generated++;
        totalAmount += amount;
      }
    }

    // Regenerating the recognition ledger is a financially-consequential
    // rewrite — record actor, mode, and scale in the audit trail. A non-zero
    // blockedByPeriodLock is itself audit-relevant: it
    // proves a closed period protected already-reported rows from this run.
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.REV_REC_GENERATE,
      entityType: "rev_rec_schedules",
      entityId: ctx.orgId,
      changes: {
        generation: {
          before: null,
          after: {
            mode: body.mode ?? "closed",
            generated,
            dealsProcessed: deals.length,
            totalAmount,
            blockedByPeriodLock,
          },
        },
      },
      request,
    });

    return NextResponse.json({
      message: `Generated ${generated} rev-rec schedules`,
      generated,
      dealsProcessed: deals.length,
      totalAmount,
      blockedByPeriodLock,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to generate schedules";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// ─── Period lock guard ──────────────────────────────────────────

/**
 * True if any allocation month in `schedule` falls inside a closed period.
 * Closing a period blocks the ENTIRE schedule from
 * being rewritten (not just its locked months) — a schedule that has
 * already been reported for a closed month should not be silently split
 * or partially regenerated, since that would change the recognized total
 * for the closed period through the back door of a mid-schedule rewrite.
 */
function scheduleBlockedByPeriodLock(schedule: RevRecSchedule, lockedPeriods: Set<string>): boolean {
  if (lockedPeriods.size === 0) return false;
  return schedule.allocations.some((a) => lockedPeriods.has(a.month));
}

// ─── Upsert helper ──────────────────────────────────────────────

interface ScheduleInput {
  dealHubspotId: string;
  dealName: string;
  lineItemHubspotId: string | null;
  lineItemName: string | null;
  owner: string | null;
  company: string | null;
  totalAmount: number;
  currency: string;
  startDate: Date;
  durationMonths: number;
  monthlySchedule: unknown[];
  status?: string;
  recognitionMethod: string;
}

async function upsertSchedule(orgId: string, input: ScheduleInput) {
  await client.unsafe(
    `INSERT INTO rev_rec_schedules (
       id, org_id, deal_hubspot_id, deal_name, line_item_hubspot_id,
       line_item_name, owner, company, total_amount, currency, start_date,
       end_date, duration_months, recognition_method, monthly_schedule,
       status, created_at, updated_at
     ) VALUES (
       gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
       $11, $12, $13, $14, $15, NOW(), NOW()
     )
     ON CONFLICT (org_id, deal_hubspot_id, COALESCE(line_item_hubspot_id, '__DEAL__'))
     DO UPDATE SET
       deal_name = EXCLUDED.deal_name,
       line_item_name = EXCLUDED.line_item_name,
       owner = EXCLUDED.owner,
       company = EXCLUDED.company,
       total_amount = EXCLUDED.total_amount,
       currency = EXCLUDED.currency,
       start_date = EXCLUDED.start_date,
       end_date = EXCLUDED.end_date,
       duration_months = EXCLUDED.duration_months,
       recognition_method = EXCLUDED.recognition_method,
       monthly_schedule = EXCLUDED.monthly_schedule,
       status = EXCLUDED.status,
       updated_at = NOW()`,
    [
      orgId,
      input.dealHubspotId,
      input.dealName,
      input.lineItemHubspotId,
      input.lineItemName,
      input.owner,
      input.company,
      input.totalAmount,
      input.currency,
      input.startDate.toISOString(),
      // End date = last day of the final month of the contract
      // e.g. start Apr 1 + 36mo → Mar 31 (not Apr 1)
      (() => {
        const end = new Date(input.startDate);
        end.setUTCMonth(end.getUTCMonth() + input.durationMonths);
        end.setUTCDate(end.getUTCDate() - 1); // back up one day: Apr 1 → Mar 31
        return end.toISOString();
      })(),
      input.durationMonths,
      input.recognitionMethod,
      JSON.stringify(input.monthlySchedule),
      input.status ?? "active",
    ]
  );
}
