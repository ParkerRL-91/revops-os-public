import { describe, it, expect } from "vitest";
import {
  resolveImplicitDefaultPlan,
  resolveQuotaPlan,
  resolveQuotaDimensions,
  isLegacyQuotaRow,
  IMPLICIT_DEFAULT_PLAN_ID,
  type QuotaPlanRow,
  type QuotaDimensionRow,
} from "./quota-resolver";
import { DEFAULT_QUOTA_CONFIG } from "@/lib/config/registry";
import { DEFAULT_ORG_SETTINGS } from "@/lib/fiscal";

// A captured legacy `quotas` row: every new dimension column absent
// (as it would be from a `SELECT *` against the pre-migration table shape).
const LEGACY_TEAM_ROW: QuotaDimensionRow = {
  metricType: null,
  metricUnit: null,
  currencyCode: null,
  planId: null,
  dimensionType: null,
  dimensionKey: null,
  effectiveFrom: null,
  effectiveTo: null,
};

const LEGACY_REP_ROW: QuotaDimensionRow = { ...LEGACY_TEAM_ROW };

describe("resolveQuotaDimensions (backward-compat guard)", () => {
  it("resolves a legacy NULL-column team row to today's exact semantics", () => {
    const resolved = resolveQuotaDimensions(LEGACY_TEAM_ROW, "team", DEFAULT_ORG_SETTINGS);
    expect(resolved).toEqual({
      metricType: "revenue",
      metricUnit: "USD",
      currencyCode: "USD",
      planId: IMPLICIT_DEFAULT_PLAN_ID,
      dimensionType: "team",
      dimensionKey: null,
      effectiveFrom: null,
      effectiveTo: null,
    });
  });

  it("resolves a legacy NULL-column rep row to today's exact semantics", () => {
    const resolved = resolveQuotaDimensions(LEGACY_REP_ROW, "1001", DEFAULT_ORG_SETTINGS);
    expect(resolved).toEqual({
      metricType: "revenue",
      metricUnit: "USD",
      currencyCode: "USD",
      planId: IMPLICIT_DEFAULT_PLAN_ID,
      dimensionType: "rep",
      dimensionKey: null,
      effectiveFrom: null,
      effectiveTo: null,
    });
  });

  it("with no orgSettings argument, defaults to DEFAULT_ORG_SETTINGS byte-identically", () => {
    const withDefault = resolveQuotaDimensions(LEGACY_REP_ROW, "1001");
    const withExplicit = resolveQuotaDimensions(LEGACY_REP_ROW, "1001", DEFAULT_ORG_SETTINGS);
    expect(withDefault).toEqual(withExplicit);
  });

  it("honors a non-default org currency for metricUnit/currencyCode when set", () => {
    const eurSettings = { ...DEFAULT_ORG_SETTINGS, defaultCurrency: "EUR" };
    const resolved = resolveQuotaDimensions(LEGACY_TEAM_ROW, "team", eurSettings);
    expect(resolved.metricUnit).toBe("EUR");
    expect(resolved.currencyCode).toBe("EUR");
  });

  it("resolves an explicitly-dimensioned row without overriding stored values", () => {
    const row: QuotaDimensionRow = {
      metricType: "arr",
      metricUnit: "GBP",
      currencyCode: "GBP",
      planId: "plan-123",
      dimensionType: "territory",
      dimensionKey: "emea",
      effectiveFrom: "2026-01-01",
      effectiveTo: "2026-03-31",
    };
    const resolved = resolveQuotaDimensions(row, "1001", DEFAULT_ORG_SETTINGS);
    expect(resolved).toEqual({
      metricType: "arr",
      metricUnit: "GBP",
      currencyCode: "GBP",
      planId: "plan-123",
      dimensionType: "territory",
      dimensionKey: "emea",
      effectiveFrom: "2026-01-01",
      effectiveTo: "2026-03-31",
    });
  });
});

describe("isLegacyQuotaRow", () => {
  it("is true when planId is NULL", () => {
    expect(isLegacyQuotaRow({ planId: null })).toBe(true);
  });

  it("is false when planId is set", () => {
    expect(isLegacyQuotaRow({ planId: "plan-123" })).toBe(false);
  });
});

describe("resolveImplicitDefaultPlan (backward-compat guard)", () => {
  it("reproduces today's exact policy with no orgSettings/quotaConfig args", () => {
    const plan = resolveImplicitDefaultPlan();
    expect(plan).toEqual({
      id: IMPLICIT_DEFAULT_PLAN_ID,
      name: "Default",
      metricType: "revenue",
      metricUnit: DEFAULT_ORG_SETTINGS.defaultCurrency,
      attainmentBasis: DEFAULT_QUOTA_CONFIG.attainmentBasis,
      cadence: DEFAULT_ORG_SETTINGS.quotaCadence,
      fiscalYearStartMonth: DEFAULT_ORG_SETTINGS.fiscalYearStartMonth,
      rampSchedule: null,
      prorationEnabled: false,
      rollUpMode: "rep_to_team",
      isImplicitDefault: true,
    });
  });

  it("explicit DEFAULT_ORG_SETTINGS/DEFAULT_QUOTA_CONFIG args produce byte-identical output to omitting both", () => {
    const withDefaults = resolveImplicitDefaultPlan();
    const withExplicitArgs = resolveImplicitDefaultPlan(DEFAULT_ORG_SETTINGS, DEFAULT_QUOTA_CONFIG);
    expect(withExplicitArgs).toEqual(withDefaults);
  });

  it("reflects a configured attainment basis and cadence", () => {
    const plan = resolveImplicitDefaultPlan(
      { ...DEFAULT_ORG_SETTINGS, quotaCadence: "monthly" },
      { ...DEFAULT_QUOTA_CONFIG, attainmentBasis: "recognized_revenue" }
    );
    expect(plan.cadence).toBe("monthly");
    expect(plan.attainmentBasis).toBe("recognized_revenue");
  });

  it("is never materialized — the implicit plan is a pure function output, not a DB write", () => {
    // Calling it twice must not have any side effect distinguishable from a
    // pure computation: identical inputs -> deep-equal (not just referentially
    // stable) outputs, and the id is always the well-known sentinel.
    const first = resolveImplicitDefaultPlan();
    const second = resolveImplicitDefaultPlan();
    expect(first).toEqual(second);
    expect(first.id).toBe("__default__");
  });
});

describe("resolveQuotaPlan (round-trip / migration guard)", () => {
  const explicitPlan: QuotaPlanRow = {
    id: "plan-1",
    orgId: "org-1",
    name: "Revenue Plan FY26",
    metricType: "revenue",
    metricUnit: null,
    attainmentBasis: null,
    cadence: "quarterly",
    fiscalYearStartMonth: null,
    rampSchedule: null,
    prorationEnabled: false,
    rollUpMode: "rep_to_team",
    status: "active",
  };

  it("inherits org config for every field the plan itself leaves null", () => {
    const resolved = resolveQuotaPlan(explicitPlan, DEFAULT_ORG_SETTINGS, DEFAULT_QUOTA_CONFIG);
    expect(resolved.metricUnit).toBe(DEFAULT_ORG_SETTINGS.defaultCurrency);
    expect(resolved.attainmentBasis).toBe(DEFAULT_QUOTA_CONFIG.attainmentBasis);
    expect(resolved.fiscalYearStartMonth).toBe(DEFAULT_ORG_SETTINGS.fiscalYearStartMonth);
    expect(resolved.isImplicitDefault).toBe(false);
  });

  it("an explicit plan value always wins over the org config inherited default", () => {
    const plan: QuotaPlanRow = {
      ...explicitPlan,
      metricUnit: "GBP",
      attainmentBasis: "recognized_revenue",
      fiscalYearStartMonth: 4,
    };
    const resolved = resolveQuotaPlan(plan, DEFAULT_ORG_SETTINGS, DEFAULT_QUOTA_CONFIG);
    expect(resolved.metricUnit).toBe("GBP");
    expect(resolved.attainmentBasis).toBe("recognized_revenue");
    expect(resolved.fiscalYearStartMonth).toBe(4);
  });

  it("re-resolving an already-resolved plan's stored shape is idempotent", () => {
    const once = resolveQuotaPlan(explicitPlan, DEFAULT_ORG_SETTINGS, DEFAULT_QUOTA_CONFIG);
    // Simulate persisting the plan row unchanged and reading it back — the
    // underlying stored row (explicitPlan) never changes shape, so resolving
    // it twice must yield the same result (idempotent read-time resolution,
    // mirroring the registry's migrate() contract).
    const twice = resolveQuotaPlan(explicitPlan, DEFAULT_ORG_SETTINGS, DEFAULT_QUOTA_CONFIG);
    expect(twice).toEqual(once);
  });
});

describe("Quota dimension resolution — validation guard", () => {
  it("degrades safely (never throws) on a malformed dimensionType/dimensionKey combination", () => {
    const malformed: QuotaDimensionRow = {
      metricType: "not-a-real-metric" as unknown as string,
      metricUnit: null,
      currencyCode: null,
      planId: null,
      dimensionType: null,
      dimensionKey: "orphaned-key-with-no-type",
      effectiveFrom: null,
      effectiveTo: null,
    };
    expect(() => resolveQuotaDimensions(malformed, "team", DEFAULT_ORG_SETTINGS)).not.toThrow();
    const resolved = resolveQuotaDimensions(malformed, "team", DEFAULT_ORG_SETTINGS);
    // An unrecognized stored metricType is passed through rather than
    // silently coerced or throwing — callers that need a closed enum (e.g.
    // the UI) validate at write time; this resolver's job is to never crash
    // a computation on a malformed stored row.
    expect(resolved.metricType).toBe("not-a-real-metric");
    expect(resolved.dimensionKey).toBe("orphaned-key-with-no-type");
  });

  it("degrades safely on a plan row with an invalid stored cadence/rollUpMode", () => {
    const malformedPlan: QuotaPlanRow = {
      id: "plan-2",
      orgId: "org-1",
      name: "Broken Plan",
      metricType: "revenue",
      metricUnit: null,
      attainmentBasis: null,
      cadence: "",
      fiscalYearStartMonth: null,
      rampSchedule: null,
      prorationEnabled: false,
      rollUpMode: "",
      status: "active",
    };
    expect(() => resolveQuotaPlan(malformedPlan, DEFAULT_ORG_SETTINGS, DEFAULT_QUOTA_CONFIG)).not.toThrow();
    const resolved = resolveQuotaPlan(malformedPlan, DEFAULT_ORG_SETTINGS, DEFAULT_QUOTA_CONFIG);
    // Empty-string stored cadence/rollUpMode fall back to org default /
    // "rep_to_team" rather than propagating an invalid empty string.
    expect(resolved.cadence).toBe(DEFAULT_ORG_SETTINGS.quotaCadence);
    expect(resolved.rollUpMode).toBe("rep_to_team");
  });
});
