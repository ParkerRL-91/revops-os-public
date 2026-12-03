/**
 * Data readiness against hand-built org states.
 */
import { describe, expect, it } from "vitest";
import { getTemplate, LINKED_METRICS, METRIC_TEMPLATES } from "./catalog";
import { checkLinkedReadiness, checkReadiness, valueOptions } from "./readiness";
import { PARAMS, propertyCandidates } from "./params";
import { buildGuidedMetric } from "./build";
import { richContext } from "./test-fixtures";
import type { ReadinessContext } from "./types";

const t = (id: string) => {
  const template = getTemplate(id);
  if (!template) throw new Error(id);
  return template;
};

function without(ctx: ReadinessContext, object: string, ...props: string[]): ReadinessContext {
  const populated = { ...ctx.populated, [object]: { ...ctx.populated[object] } };
  for (const p of props) delete populated[object]![p];
  return { ...ctx, populated };
}

describe("readiness", () => {
  it("every template is ready on a fully synced org with its suggested answers", () => {
    const ctx = richContext();
    for (const template of METRIC_TEMPLATES) {
      const r = checkReadiness(template, ctx);
      expect({ id: template.id, status: r.status, reasons: r.reasons, pending: r.pendingParams }).toEqual({
        id: template.id,
        status: "ready",
        reasons: [],
        pending: [],
      });
    }
  });

  it("is unavailable, with the reason and a fix, when the object never synced", () => {
    const ctx = richContext({ objectCounts: { ...richContext().objectCounts, emails: 0, calls: 0 } });
    const emails = checkReadiness(t("emails_logged"), ctx);
    expect(emails.status).toBe("unavailable");
    expect(emails.reasons[0]).toMatch(/Emails are not part of your HubSpot sync/);
    expect(emails.fix?.href).toBe("/settings#integrations");
    expect(checkReadiness(t("calls_logged"), ctx).reasons[0]).toBe("No calls have synced from HubSpot yet.");
  });

  it("is unavailable when a required field is empty on every record, naming the field", () => {
    const r = checkReadiness(t("sales_cycle"), without(richContext(), "deals", "days_to_close"));
    expect(r.status).toBe("unavailable");
    expect(r.reasons[0]).toBe('None of your 100 deals have "Days to close" filled in.');
    expect(r.fix?.label).toMatch(/Days to close/);
  });

  it("warns, but still runs, when a field is only partly filled in", () => {
    const ctx = richContext();
    ctx.populated.deals!.days_to_close = 30;
    const r = checkReadiness(t("sales_cycle"), ctx);
    expect(r.status).toBe("ready");
    expect(r.warnings[0]).toMatch(/Only 30% of your deals have "Days to close"/);
  });

  it("takes the first populated field of a list (manual forecast category, else HubSpot's)", () => {
    const r = checkReadiness(t("commit_accuracy"), without(richContext(), "deals", "hs_manual_forecast_category"));
    expect(r.status).toBe("ready");
    const none = checkReadiness(t("commit_accuracy"), without(richContext(), "deals", "hs_manual_forecast_category", "hs_forecast_category"));
    expect(none.reasons[0]).toMatch(/"Forecast category \(set by the rep\)" or "Forecast category"/);
  });

  it("asks a quick question when a mapping has no default (renewal values, target, renewal date)", () => {
    const ctx = richContext({ values: { "deals.hs_deal_type": ["newbusiness", "upsell"] }, renewalDealTypeValue: "renewal_custom" });
    const nrr = checkReadiness(t("nrr"), ctx);
    expect(nrr.status).toBe("needs_answer");
    expect(nrr.pendingParams).toEqual(["renewalValues"]);
    // Answering it makes the metric ready.
    expect(checkReadiness(t("nrr"), ctx, { renewalValues: "upsell" }).status).toBe("ready");

    const noQuota = richContext({ quotaTargets: {}, hasQuotas: false });
    const coverage = checkReadiness(t("pipeline_coverage"), noQuota);
    expect(coverage.pendingParams).toEqual(["target"]);
    expect(coverage.fix?.href).toBe("/settings#quotas");
    expect(checkReadiness(t("pipeline_coverage"), richContext()).suggested.target).toBe("500000");

    const noRenewalDate = richContext({ fieldMappings: {} });
    expect(checkReadiness(t("renewal_dates_upcoming"), noRenewalDate).pendingParams).toEqual(["renewalDateProperty"]);
  });

  it("re-reads saved mappings: an explicit owner mapping wins over hubspot_owner_id", () => {
    const ctx = richContext({ fieldMappings: { deal_owner: "account_executive" } });
    ctx.populated.deals!.account_executive = 80;
    expect(checkReadiness(t("win_rate"), ctx, { breakdown: "rep" }).suggested.ownerProperty).toBe("account_executive");
  });

  it("finds the deal type in dealtype when hs_deal_type is empty", () => {
    const ctx = without(richContext(), "deals", "hs_deal_type");
    ctx.populated.deals!.dealtype = 90;
    ctx.values["deals.dealtype"] = ["newbusiness", "existingbusiness"];
    const r = checkReadiness(t("new_business_bookings"), ctx);
    expect(r.suggested.dealTypeProperty).toBe("dealtype");
    expect(r.suggested.newValues).toBe("newbusiness");
    expect(r.status).toBe("ready");
  });

  it("marks a breakdown unavailable when its field is empty, or asks its question", () => {
    const noSegment = checkReadiness(t("win_rate"), richContext({ fieldMappings: {} }));
    expect(noSegment.status).toBe("ready");
    expect(noSegment.breakdowns.segment).toMatchObject({ available: false, needs: "segmentProperty" });
    const noSource = checkReadiness(t("win_rate"), without(richContext(), "deals", "hs_analytics_source"));
    expect(noSource.breakdowns.source).toMatchObject({ available: false });
    expect(noSource.breakdowns.source?.reason).toMatch(/Original source/);
    expect(noSource.breakdowns.rep?.available).toBe(true);
  });

  it("blocks money fields stored in each deal's currency when deals use several currencies", () => {
    const multi = richContext({ dealCurrencies: ["EUR", "USD", "GBP"] });
    const arr = checkReadiness(t("arr_won"), multi);
    expect(arr.status).toBe("unavailable");
    expect(arr.reasons[0]).toMatch(/3 currencies \(EUR, USD, GBP\)/);
    expect(checkReadiness(t("product_revenue"), multi).status).toBe("unavailable");
    // Deal amount metrics convert to home currency and stay available.
    expect(checkReadiness(t("bookings"), multi).status).toBe("ready");
  });

  it("stage conversion needs one pipeline and its Date entered stage fields", () => {
    const ctx = richContext({ defaultPipeline: "" });
    expect(checkReadiness(t("stage_conversion"), ctx).pendingParams).toEqual(["pipeline"]);
    expect(checkReadiness(t("stage_conversion"), ctx, { pipeline: "default" }).status).toBe("ready");
    const noDates = checkReadiness(t("stage_conversion"), ctx, { pipeline: "renewals" });
    expect(noDates.status).toBe("unavailable");
    expect(noDates.reasons[0]).toMatch(/Date entered stage.*Renewals pipeline/);
  });

  it("the active-customer rule decides which company field is required", () => {
    const ctx = without(richContext(), "companies", "total_revenue");
    expect(checkReadiness(t("customer_count"), ctx, { activeCustomerRule: "lifecycle" }).status).toBe("ready");
    expect(checkReadiness(t("customer_count"), ctx, { activeCustomerRule: "won_deal" }).reasons[0]).toMatch(/Total revenue/);
  });

  it("says when a property the user picked is empty", () => {
    const r = checkReadiness(t("stale_deals"), richContext(), { lastActivityProperty: "never_filled" });
    expect(r.status).toBe("unavailable");
    expect(r.reasons[0]).toMatch(/The property you picked .* Pick another one/);
  });

  it("linked metrics are ready only when their source data exists", () => {
    const quotas = LINKED_METRICS.find((m) => m.id === "rep_quota_attainment")!;
    expect(checkLinkedReadiness(quotas, richContext()).status).toBe("ready");
    expect(checkLinkedReadiness(quotas, richContext({ hasQuotas: false })).fix?.href).toBe("/settings#quotas");
  });
});

describe("question options", () => {
  it("offers populated candidate properties, most filled first", () => {
    const ctx = richContext();
    ctx.populated.deals!.account_executive = 80;
    const names = propertyCandidates(ctx, PARAMS.ownerProperty).map((c) => c.name);
    expect(names[0]).toBe("hubspot_owner_id");
    expect(names).toContain("account_executive");
    expect(names).not.toContain("amount");
  });

  it("offers the deal type values for value questions", () => {
    expect(valueOptions("renewalValues", richContext(), { dealTypeProperty: "hs_deal_type" })).toEqual(["newbusiness", "existingbusiness", "expansion"]);
  });
});

describe("definitions shown with the result", () => {
  it("states the window, pipeline and the measure's rule", () => {
    const m = buildGuidedMetric(t("win_rate"), { breakdown: "rep", window: "last_quarter" }, richContext());
    expect(m.title).toBe("Win rate by rep");
    expect(m.definition).toEqual([
      "Pipeline: New business.",
      "Time window: last quarter, by close date.",
      "Win rate = won deals / closed deals (won + lost).",
      "Broken down by rep.",
    ]);
    expect(m.widget).toEqual({ type: "bar_chart", xField: "hubspot_owner_id", yField: "win_rate", formatting: { suffix: "%", decimals: 1 } });
  });

  it("maps each visualization to a dashboard widget type", () => {
    const ctx = richContext();
    expect(buildGuidedMetric(t("bookings"), { breakdown: "none" }, ctx).widget.type).toBe("metric_card");
    expect(buildGuidedMetric(t("bookings"), { breakdown: "month" }, ctx).widget).toMatchObject({ type: "line_chart", xField: "period", dateGranularity: "month" });
    expect(buildGuidedMetric(t("stage_conversion"), {}, ctx).widget.type).toBe("data_table");
  });
});
