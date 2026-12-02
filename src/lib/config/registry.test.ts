import { describe, it, expect, vi, beforeEach } from "vitest";

const findFirstMock = vi.fn();

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      organizations: {
        findFirst: findFirstMock,
      },
    },
  },
  schema: {
    organizations: { id: "id", _name: "organizations" },
  },
}));

const {
  CONFIG_REGISTRY,
  getOrgConfigSection,
  resolveConfigSection,
  mergeConfigSectionIntoOrgConfig,
  isConfigSectionKey,
  DEFAULT_REV_REC_CONFIG,
  DEFAULT_QUOTA_CONFIG,
  DEFAULT_BOOKINGS_CONFIG,
  DEFAULT_REVENUE_CATEGORIES_CONFIG,
  DEFAULT_STAGE_CLASSIFICATION,
  DEFAULT_FORECAST_CATEGORIES_CONFIG,
} = await import("./registry");

const { DEFAULT_ORG_SETTINGS } = await import("@/lib/fiscal");
const { DEFAULT_ARR_CONFIG } = await import("@/lib/subscriptions/arr-config");

beforeEach(() => {
  findFirstMock.mockReset();
});

// ─── Guard 1: backward-compat / defaults-equivalence ─────────────
// getOrgConfigSection with a null/empty stored config must deep-equal each
// legacy default constant, for every registered namespace. This is the
// backward-compatibility test: an org with no configuration must see
// exactly today's constants.

describe("getOrgConfigSection — backward-compat guard", () => {
  it("returns DEFAULT_ORG_SETTINGS verbatim when orgConfig has no orgSettings key", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const result = await getOrgConfigSection("org-1", "orgSettings");
    expect(result).toEqual(DEFAULT_ORG_SETTINGS);
  });

  it("returns DEFAULT_ORG_SETTINGS verbatim when orgConfig is null", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: null });
    const result = await getOrgConfigSection("org-1", "orgSettings");
    expect(result).toEqual(DEFAULT_ORG_SETTINGS);
  });

  it("returns DEFAULT_ARR_CONFIG verbatim when orgConfig has no arrConfig key", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const result = await getOrgConfigSection("org-1", "arrConfig");
    expect(result).toEqual(DEFAULT_ARR_CONFIG);
  });

  it("returns the data-quality UI defaults verbatim when unset", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const result = await getOrgConfigSection("org-1", "dataQuality");
    expect(result).toEqual({
      categories: {
        completeness: { enabled: true, severity: "error", weight: 30 },
        format: { enabled: true, severity: "warning", weight: 15 },
        consistency: { enabled: true, severity: "warning", weight: 25 },
        timeliness: { enabled: true, severity: "info", weight: 15 },
        uniqueness: { enabled: true, severity: "error", weight: 15 },
      },
      alertChannels: { email: false, slack: false, in_app: true },
      alertThreshold: 80,
    });
  });

  it("returns empty fieldVisibility map when unset", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const result = await getOrgConfigSection("org-1", "fieldVisibility");
    expect(result).toEqual({ fieldVisibility: {} });
  });

  it("returns DEFAULT_ROLE_VIEWS verbatim when unset", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const result = await getOrgConfigSection("org-1", "roleViews");
    expect(result).toEqual({
      admin: { hiddenPages: [] },
      manager: { hiddenPages: [] },
      rep: { hiddenPages: ["/settings", "/audit", "/automation", "/recipes", "/data-quality"] },
      viewer: { hiddenPages: ["/settings", "/audit", "/automation", "/recipes", "/data-quality"] },
    });
  });

  it("returns empty notificationTransport fields when unset (flat storage)", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const result = await getOrgConfigSection("org-1", "notificationTransport");
    expect(result).toEqual({ slackWebhookUrl: "", emailFrom: "", emailRecipients: "" });
  });

  it("reads notificationTransport fields from the TOP LEVEL of orgConfig, not a nested key", async () => {
    findFirstMock.mockResolvedValue({
      orgConfig: { slackWebhookUrl: "https://hooks.slack.com/abc", emailFrom: "alerts@co.com" },
    });
    const result = await getOrgConfigSection("org-1", "notificationTransport");
    expect(result).toEqual({
      slackWebhookUrl: "https://hooks.slack.com/abc",
      emailFrom: "alerts@co.com",
      emailRecipients: "",
    });
  });

  it("merges partial saved config under defaults for a nested section", async () => {
    findFirstMock.mockResolvedValue({
      orgConfig: { orgSettings: { fiscalYearStartMonth: 4 } },
    });
    const result = await getOrgConfigSection("org-1", "orgSettings");
    expect(result).toEqual({ ...DEFAULT_ORG_SETTINGS, fiscalYearStartMonth: 4 });
  });

  it("returns DEFAULT_BOOKINGS_CONFIG verbatim when orgConfig has no bookingsConfig key", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const result = await getOrgConfigSection("org-1", "bookingsConfig");
    expect(result).toEqual(DEFAULT_BOOKINGS_CONFIG);
  });

  it("returns DEFAULT_REVENUE_CATEGORIES_CONFIG verbatim when orgConfig has no revenueCategoriesConfig key", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const result = await getOrgConfigSection("org-1", "revenueCategoriesConfig");
    expect(result).toEqual(DEFAULT_REVENUE_CATEGORIES_CONFIG);
  });

  it("returns DEFAULT_STAGE_CLASSIFICATION verbatim when orgConfig has no stageClassification key", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const result = await getOrgConfigSection("org-1", "stageClassification");
    expect(result).toEqual(DEFAULT_STAGE_CLASSIFICATION);
    expect(result).toEqual({ overrides: {} });
  });

  it("returns DEFAULT_FORECAST_CATEGORIES_CONFIG verbatim when orgConfig has no forecastCategories key", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const result = await getOrgConfigSection("org-1", "forecastCategories");
    expect(result).toEqual(DEFAULT_FORECAST_CATEGORIES_CONFIG);
  });

  it("DEFAULT_FORECAST_CATEGORIES_CONFIG is exactly [COMMIT, BEST_CASE, PIPELINE], id===label, none archived", () => {
    expect(DEFAULT_FORECAST_CATEGORIES_CONFIG.categories).toEqual([
      { id: "COMMIT", label: "COMMIT", archived: false },
      { id: "BEST_CASE", label: "BEST_CASE", archived: false },
      { id: "PIPELINE", label: "PIPELINE", archived: false },
    ]);
  });

  it("degrades safely (falls back to defaults) on a malformed stored shape, never throws", async () => {
    findFirstMock.mockResolvedValue({
      orgConfig: { arrConfig: { methodology: "not_a_real_methodology", termCapMonths: "banana" } },
    });
    await expect(getOrgConfigSection("org-1", "arrConfig")).resolves.toEqual(DEFAULT_ARR_CONFIG);
  });

  it("degrades safely when orgConfig[key] is a non-object (e.g. a stray string)", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: { orgSettings: "corrupted" } });
    await expect(getOrgConfigSection("org-1", "orgSettings")).resolves.toEqual(DEFAULT_ORG_SETTINGS);
  });

  it("degrades safely when the org row itself is missing", async () => {
    findFirstMock.mockResolvedValue(undefined);
    await expect(getOrgConfigSection("org-1", "orgSettings")).resolves.toEqual(DEFAULT_ORG_SETTINGS);
  });

  it("returns DEFAULT_REV_REC_CONFIG verbatim when orgConfig has no revRec key", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const result = await getOrgConfigSection("org-1", "revRec");
    expect(result).toEqual(DEFAULT_REV_REC_CONFIG);
  });

  it("returns DEFAULT_REV_REC_CONFIG verbatim when orgConfig is null (revRec)", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: null });
    const result = await getOrgConfigSection("org-1", "revRec");
    expect(result).toEqual(DEFAULT_REV_REC_CONFIG);
  });

  it("returns DEFAULT_QUOTA_CONFIG verbatim when orgConfig has no quotaConfig key", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const result = await getOrgConfigSection("org-1", "quotaConfig");
    expect(result).toEqual(DEFAULT_QUOTA_CONFIG);
  });

  it("returns DEFAULT_QUOTA_CONFIG verbatim when orgConfig is null (quotaConfig)", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: null });
    const result = await getOrgConfigSection("org-1", "quotaConfig");
    expect(result).toEqual(DEFAULT_QUOTA_CONFIG);
  });

  it("DEFAULT_QUOTA_CONFIG reproduces today's hardcoded attainment/coverage policy", () => {
    expect(DEFAULT_QUOTA_CONFIG).toEqual({
      attainmentBasis: "closed_won",
      creditingProperty: "hubspot_owner_id",
      pipelineScope: [],
      lookbackPeriods: 4,
      rampExcludedFromTeamAverage: true,
      calibrationMethod: "trailing_average",
      // additive fields — empty/none reproduces today's
      // exact two-level rep/team rollup, never-prorated, no-tier behavior.
      rollups: [],
      prorationPolicy: "none",
      tiers: [],
    });
  });

  it("returns DEFAULT_NLQ_CONFIG verbatim when orgConfig has no nlq key", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const result = await getOrgConfigSection("org-1", "nlq");
    expect(result).toEqual({ aliases: {} });
  });

  it("returns DEFAULT_TAGS_CONFIG verbatim when orgConfig has no tags key", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const result = await getOrgConfigSection("org-1", "tags");
    expect(result).toEqual({ registry: [] });
  });
});

// ─── Guard 2: config validation ───────────────────────────────────
// Invalid config must never reach the "resolved" value used by a
// computation — resolveConfigSection must fall back to defaults rather
// than let a bad value (out of enum, wrong type, out of range) through.

describe("resolveConfigSection — validation guard", () => {
  it("rejects an out-of-range numeric field and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.arrConfig;
    const result = resolveConfigSection(def, { termCapMonths: 99999 });
    expect(result).toEqual(DEFAULT_ARR_CONFIG);
  });

  it("rejects an invalid enum value and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.arrConfig;
    const result = resolveConfigSection(def, { methodology: "made_up_methodology" });
    expect(result).toEqual(DEFAULT_ARR_CONFIG);
  });

  it("rejects a non-integer fiscalYearStartMonth and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.orgSettings;
    const result = resolveConfigSection(def, { fiscalYearStartMonth: 3.5 });
    expect(result).toEqual(DEFAULT_ORG_SETTINGS);
  });

  it("accepts valid partial input merged under defaults", () => {
    const def = CONFIG_REGISTRY.orgSettings;
    const result = resolveConfigSection(def, { fiscalYearStartMonth: 7 });
    expect(result).toEqual({ ...DEFAULT_ORG_SETTINGS, fiscalYearStartMonth: 7 });
  });

  it("never throws on any malformed input", () => {
    const def = CONFIG_REGISTRY.dataQuality;
    expect(() => resolveConfigSection(def, { categories: "not-an-object", alertThreshold: -50 })).not.toThrow();
    expect(() => resolveConfigSection(def, null)).not.toThrow();
    expect(() => resolveConfigSection(def, "a string")).not.toThrow();
    expect(() => resolveConfigSection(def, 12345)).not.toThrow();
    expect(() => resolveConfigSection(def, ["array", "not", "object"])).not.toThrow();
  });

  it("rejects a curve with a negative weight and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.revRec;
    const result = resolveConfigSection(def, { customCurves: { bad: [10, -5, 10] } });
    expect(result).toEqual(DEFAULT_REV_REC_CONFIG);
  });

  it("rejects a curve with zero entries and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.revRec;
    const result = resolveConfigSection(def, { customCurves: { empty: [] } });
    expect(result).toEqual(DEFAULT_REV_REC_CONFIG);
  });

  it("rejects a curve with more than 120 entries and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.revRec;
    const result = resolveConfigSection(def, { customCurves: { tooLong: new Array(121).fill(1) } });
    expect(result).toEqual(DEFAULT_REV_REC_CONFIG);
  });

  it("rejects a curve with all-zero weights and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.revRec;
    const result = resolveConfigSection(def, { customCurves: { allZero: [0, 0, 0] } });
    expect(result).toEqual(DEFAULT_REV_REC_CONFIG);
  });

  it("accepts a valid custom curve and a defaultMethod naming it", () => {
    const def = CONFIG_REGISTRY.revRec;
    const result = resolveConfigSection(def, {
      defaultMethod: "ramp",
      customCurves: { ramp: [1, 2, 3, 4] },
    });
    expect(result).toEqual({ ...DEFAULT_REV_REC_CONFIG, defaultMethod: "ramp", customCurves: { ramp: [1, 2, 3, 4] } });
  });

  it("rejects an invalid attainmentBasis enum value and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.quotaConfig;
    const result = resolveConfigSection(def, { attainmentBasis: "bookings" });
    expect(result).toEqual(DEFAULT_QUOTA_CONFIG);
  });

  it("rejects a creditingProperty that fails the [a-z0-9_]+ allowlist and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.quotaConfig;
    const result = resolveConfigSection(def, { creditingProperty: "owner; DROP TABLE quotas;" });
    expect(result).toEqual(DEFAULT_QUOTA_CONFIG);
  });

  it("rejects an out-of-range lookbackPeriods and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.quotaConfig;
    expect(resolveConfigSection(def, { lookbackPeriods: 0 })).toEqual(DEFAULT_QUOTA_CONFIG);
    expect(resolveConfigSection(def, { lookbackPeriods: 25 })).toEqual(DEFAULT_QUOTA_CONFIG);
  });

  it("accepts a valid quotaConfig override merged under defaults", () => {
    const def = CONFIG_REGISTRY.quotaConfig;
    const result = resolveConfigSection(def, {
      attainmentBasis: "recognized_revenue",
      lookbackPeriods: 8,
    });
    expect(result).toEqual({
      ...DEFAULT_QUOTA_CONFIG,
      attainmentBasis: "recognized_revenue",
      lookbackPeriods: 8,
    });
  });

  // ─── additive fields ────────────────────────

  it("rejects an invalid prorationPolicy enum value and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.quotaConfig;
    const result = resolveConfigSection(def, { prorationPolicy: "daily" });
    expect(result).toEqual(DEFAULT_QUOTA_CONFIG);
  });

  it("rejects a rollups entry missing required fields and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.quotaConfig;
    const result = resolveConfigSection(def, { rollups: [{ id: "grp-1" }] });
    expect(result).toEqual(DEFAULT_QUOTA_CONFIG);
  });

  it("rejects a tiers entry with a non-numeric minAttainment and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.quotaConfig;
    const result = resolveConfigSection(def, {
      tiers: [{ id: "t1", label: "At Risk", minAttainment: "low", color: "red" }],
    });
    expect(result).toEqual(DEFAULT_QUOTA_CONFIG);
  });

  it("accepts valid rollups, prorationPolicy, and tiers overrides", () => {
    const def = CONFIG_REGISTRY.quotaConfig;
    const override = {
      rollups: [{ id: "grp-1", name: "West", memberOwnerIds: ["rep-1", "rep-2"] }],
      prorationPolicy: "calendar_days" as const,
      tiers: [{ id: "t1", label: "At Risk", minAttainment: 0, color: "red" }],
    };
    const result = resolveConfigSection(def, override);
    expect(result).toEqual({ ...DEFAULT_QUOTA_CONFIG, ...override });
  });

  // ─── bookingsConfig ─────────────────────────

  it("rejects an invalid measure enum value and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.bookingsConfig;
    const result = resolveConfigSection(def, { measure: "mrr" });
    expect(result).toEqual(DEFAULT_BOOKINGS_CONFIG);
  });

  it("rejects a rules entry missing required fields and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.bookingsConfig;
    const result = resolveConfigSection(def, { rules: [{ id: "r1" }] });
    expect(result).toEqual(DEFAULT_BOOKINGS_CONFIG);
  });

  it("rejects a types entry missing required fields and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.bookingsConfig;
    const result = resolveConfigSection(def, { types: [{ id: "custom" }] });
    expect(result).toEqual(DEFAULT_BOOKINGS_CONFIG);
  });

  it("rejects a rule scope with an invalid operator and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.bookingsConfig;
    const result = resolveConfigSection(def, {
      rules: [{ id: "r1", typeId: "renewal", scope: { match: "all", rules: [{ field: "dealtype", operator: "matches_regex", value: "x" }] } }],
    });
    expect(result).toEqual(DEFAULT_BOOKINGS_CONFIG);
  });

  it("accepts a valid custom taxonomy, rules, and measure override", () => {
    const def = CONFIG_REGISTRY.bookingsConfig;
    const override = {
      types: [
        { id: "new_business", name: "New Business", archived: false },
        { id: "expansion", name: "Expansion", archived: false },
      ],
      rules: [
        { id: "r1", typeId: "expansion", scope: { match: "all" as const, rules: [{ field: "dealtype", operator: "eq" as const, value: "expansion" }] } },
      ],
      fallbackTypeId: "new_business",
      measure: "acv" as const,
      renewalDealTypeValue: "renewal_business",
    };
    const result = resolveConfigSection(def, override);
    expect(result).toEqual({ ...DEFAULT_BOOKINGS_CONFIG, ...override });
  });

  it("never throws on any malformed bookingsConfig input", () => {
    const def = CONFIG_REGISTRY.bookingsConfig;
    expect(() => resolveConfigSection(def, { rules: "not-an-array" })).not.toThrow();
    expect(() => resolveConfigSection(def, null)).not.toThrow();
    expect(() => resolveConfigSection(def, "a string")).not.toThrow();
    expect(() => resolveConfigSection(def, 12345)).not.toThrow();
  });

  // ─── revenueCategoriesConfig ────────────────

  it("rejects an invalid treatment enum value and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.revenueCategoriesConfig;
    const result = resolveConfigSection(def, {
      categories: [{ key: "software", label: "Software", treatment: "quarterly", spread: "spread" }],
    });
    expect(result).toEqual(DEFAULT_REVENUE_CATEGORIES_CONFIG);
  });

  it("rejects a rules entry missing required fields and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.revenueCategoriesConfig;
    const result = resolveConfigSection(def, { rules: [{ id: "r1" }] });
    expect(result).toEqual(DEFAULT_REVENUE_CATEGORIES_CONFIG);
  });

  it("rejects a categories entry missing required fields and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.revenueCategoriesConfig;
    const result = resolveConfigSection(def, { categories: [{ key: "custom" }] });
    expect(result).toEqual(DEFAULT_REVENUE_CATEGORIES_CONFIG);
  });

  it("rejects a rule scope with an invalid operator and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.revenueCategoriesConfig;
    const result = resolveConfigSection(def, {
      rules: [{ id: "r1", categoryKey: "services", scope: { match: "all", rules: [{ field: "product_type", operator: "matches_regex", value: "x" }] } }],
    });
    expect(result).toEqual(DEFAULT_REVENUE_CATEGORIES_CONFIG);
  });

  it("rejects an out-of-range noLineItemSplit.recurringShare and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.revenueCategoriesConfig;
    const result = resolveConfigSection(def, { noLineItemSplit: { recurringShare: 1.5 } });
    expect(result).toEqual(DEFAULT_REVENUE_CATEGORIES_CONFIG);
  });

  it("accepts a valid custom taxonomy, rules, fallback, and noLineItemSplit override", () => {
    const def = CONFIG_REGISTRY.revenueCategoriesConfig;
    const override = {
      categories: [
        { key: "software", label: "Software", treatment: "recurring" as const, spread: "spread" as const, archived: false },
        { key: "hardware", label: "Hardware", treatment: "one_time" as const, spread: "lump_sum" as const, archived: false },
      ],
      rules: [
        { id: "r1", categoryKey: "hardware", scope: { match: "all" as const, rules: [{ field: "product_type", operator: "eq" as const, value: "hardware" }] } },
      ],
      fallbackCategoryKey: "software",
      noLineItemSplit: { recurringShare: 0.6 },
    };
    const result = resolveConfigSection(def, override);
    expect(result).toEqual({ ...DEFAULT_REVENUE_CATEGORIES_CONFIG, ...override });
  });

  it("never throws on any malformed revenueCategoriesConfig input", () => {
    const def = CONFIG_REGISTRY.revenueCategoriesConfig;
    expect(() => resolveConfigSection(def, { rules: "not-an-array" })).not.toThrow();
    expect(() => resolveConfigSection(def, null)).not.toThrow();
    expect(() => resolveConfigSection(def, "a string")).not.toThrow();
    expect(() => resolveConfigSection(def, 12345)).not.toThrow();
  });

  // ─── stageClassification ────────────────────

  it("rejects an invalid outcome value in overrides and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.stageClassification;
    const result = resolveConfigSection(def, { overrides: { some_stage: "maybe" } });
    expect(result).toEqual(DEFAULT_STAGE_CLASSIFICATION);
  });

  it("accepts a valid overrides map", () => {
    const def = CONFIG_REGISTRY.stageClassification;
    const override = { overrides: { appointmentscheduled: "open" as const, closedwon_custom: "won" as const } };
    const result = resolveConfigSection(def, override);
    expect(result).toEqual(override);
  });

  it("never throws on any malformed stageClassification input", () => {
    const def = CONFIG_REGISTRY.stageClassification;
    expect(() => resolveConfigSection(def, { overrides: "not-an-object" })).not.toThrow();
    expect(() => resolveConfigSection(def, null)).not.toThrow();
    expect(() => resolveConfigSection(def, "a string")).not.toThrow();
    expect(() => resolveConfigSection(def, 12345)).not.toThrow();
  });

  // ─── forecastCategories ──────────────────────

  it("rejects a categories entry missing required fields and falls back to defaults", () => {
    const def = CONFIG_REGISTRY.forecastCategories;
    const result = resolveConfigSection(def, { categories: [{ id: "COMMIT" }] });
    expect(result).toEqual(DEFAULT_FORECAST_CATEGORIES_CONFIG);
  });

  it("accepts a valid custom category list, including an archived entry and a renamed category", () => {
    const def = CONFIG_REGISTRY.forecastCategories;
    const override = {
      categories: [
        { id: "COMMIT", label: "Commit", archived: false },
        { id: "MOST_LIKELY", label: "Most Likely", archived: false },
        { id: "PIPELINE", label: "Pipeline", archived: false },
        { id: "BEST_CASE", label: "Best Case", archived: true },
      ],
    };
    const result = resolveConfigSection(def, override);
    expect(result).toEqual(override);
  });

  it("never throws on any malformed forecastCategories input", () => {
    const def = CONFIG_REGISTRY.forecastCategories;
    expect(() => resolveConfigSection(def, { categories: "not-an-array" })).not.toThrow();
    expect(() => resolveConfigSection(def, null)).not.toThrow();
    expect(() => resolveConfigSection(def, "a string")).not.toThrow();
    expect(() => resolveConfigSection(def, 12345)).not.toThrow();
  });

  it("rejects an nlq alias value that isn't a properties->>'field' JSONB path", () => {
    const def = CONFIG_REGISTRY.nlq;
    const result = resolveConfigSection(def, { aliases: { "deal size": "DROP TABLE users; --" } });
    expect(result).toEqual({ aliases: {} });
  });

  it("accepts a valid nlq alias value", () => {
    const def = CONFIG_REGISTRY.nlq;
    const result = resolveConfigSection(def, { aliases: { "deal size": "properties->>'amount'" } });
    expect(result).toEqual({ aliases: { "deal size": "properties->>'amount'" } });
  });

  it("never throws on any malformed nlq/tags input", () => {
    expect(() => resolveConfigSection(CONFIG_REGISTRY.nlq, { aliases: "not-an-object" })).not.toThrow();
    expect(() => resolveConfigSection(CONFIG_REGISTRY.nlq, null)).not.toThrow();
    expect(() => resolveConfigSection(CONFIG_REGISTRY.tags, { registry: "not-an-array" })).not.toThrow();
    expect(() => resolveConfigSection(CONFIG_REGISTRY.tags, null)).not.toThrow();
  });
});

// ─── Guard 3: config round-trip ────────────────────────────────────
// A config saved and re-read is unchanged; unknown keys within a section
// are stripped on read (matching the existing spread-merge contract), but
// unrelated top-level orgConfig keys always round-trip untouched.

describe("mergeConfigSectionIntoOrgConfig — round-trip guard", () => {
  it("round-trips a nested section unchanged", () => {
    const def = CONFIG_REGISTRY.arrConfig;
    const value = { ...DEFAULT_ARR_CONFIG, methodology: "hs_arr" as const };
    const nextOrgConfig = mergeConfigSectionIntoOrgConfig({}, "arrConfig", value);
    const readBack = resolveConfigSection(def, nextOrgConfig.arrConfig);
    expect(readBack).toEqual(value);
  });

  it("preserves other top-level orgConfig keys when writing a nested section", () => {
    const currentOrgConfig = { roleViews: { rep: { hiddenPages: ["/x"] } } };
    const nextOrgConfig = mergeConfigSectionIntoOrgConfig(currentOrgConfig, "arrConfig", DEFAULT_ARR_CONFIG);
    expect(nextOrgConfig.roleViews).toEqual({ rep: { hiddenPages: ["/x"] } });
    expect(nextOrgConfig.arrConfig).toEqual(DEFAULT_ARR_CONFIG);
  });

  it("round-trips a flat section (notificationTransport) into top-level keys, not a nested key", () => {
    const value = { slackWebhookUrl: "https://hooks.slack.com/xyz", emailFrom: "a@b.com", emailRecipients: "" };
    const nextOrgConfig = mergeConfigSectionIntoOrgConfig({}, "notificationTransport", value);
    expect(nextOrgConfig.notificationTransport).toBeUndefined();
    expect(nextOrgConfig.slackWebhookUrl).toBe(value.slackWebhookUrl);
    expect(nextOrgConfig.emailFrom).toBe(value.emailFrom);
  });

  it("running the same merge twice (idempotent) yields the same result", () => {
    const once = mergeConfigSectionIntoOrgConfig({}, "orgSettings", DEFAULT_ORG_SETTINGS);
    const twice = mergeConfigSectionIntoOrgConfig(once, "orgSettings", DEFAULT_ORG_SETTINGS);
    expect(twice).toEqual(once);
  });

  it("round-trips a revRec section with custom curves unchanged", () => {
    const def = CONFIG_REGISTRY.revRec;
    const value = { ...DEFAULT_REV_REC_CONFIG, defaultMethod: "ramp", customCurves: { ramp: [1, 2, 3] } };
    const nextOrgConfig = mergeConfigSectionIntoOrgConfig({}, "revRec", value);
    const readBack = resolveConfigSection(def, nextOrgConfig.revRec);
    expect(readBack).toEqual(value);
  });

  it("round-trips a quotaConfig section unchanged", () => {
    const def = CONFIG_REGISTRY.quotaConfig;
    const value = {
      ...DEFAULT_QUOTA_CONFIG,
      attainmentBasis: "recognized_revenue" as const,
      pipelineScope: ["12345"],
      lookbackPeriods: 6,
    };
    const nextOrgConfig = mergeConfigSectionIntoOrgConfig({}, "quotaConfig", value);
    const readBack = resolveConfigSection(def, nextOrgConfig.quotaConfig);
    expect(readBack).toEqual(value);
  });

  it("round-trips a quotaConfig section with rollups/prorationPolicy/tiers unchanged", () => {
    const def = CONFIG_REGISTRY.quotaConfig;
    const value = {
      ...DEFAULT_QUOTA_CONFIG,
      rollups: [{ id: "grp-1", name: "West", memberOwnerIds: ["rep-1", "rep-2"] }],
      prorationPolicy: "calendar_days" as const,
      tiers: [{ id: "t1", label: "At Risk", minAttainment: 0, color: "red" }],
    };
    const nextOrgConfig = mergeConfigSectionIntoOrgConfig({}, "quotaConfig", value);
    const readBack = resolveConfigSection(def, nextOrgConfig.quotaConfig);
    expect(readBack).toEqual(value);
  });

  it("round-trips a bookingsConfig section with a custom taxonomy and rules unchanged", () => {
    const def = CONFIG_REGISTRY.bookingsConfig;
    const value = {
      ...DEFAULT_BOOKINGS_CONFIG,
      types: [
        ...DEFAULT_BOOKINGS_CONFIG.types,
        { id: "expansion", name: "Expansion", archived: false },
      ],
      rules: [
        { id: "r1", typeId: "expansion", scope: { match: "all" as const, rules: [{ field: "dealtype", operator: "eq" as const, value: "expansion" }] } },
        ...DEFAULT_BOOKINGS_CONFIG.rules,
      ],
      measure: "acv" as const,
      renewalDealTypeValue: "renewal_business",
    };
    const nextOrgConfig = mergeConfigSectionIntoOrgConfig({}, "bookingsConfig", value);
    const readBack = resolveConfigSection(def, nextOrgConfig.bookingsConfig);
    expect(readBack).toEqual(value);
  });

  it("round-trips an archived bookingsConfig type unchanged (archived-not-deleted)", () => {
    const def = CONFIG_REGISTRY.bookingsConfig;
    const value = {
      ...DEFAULT_BOOKINGS_CONFIG,
      types: [
        ...DEFAULT_BOOKINGS_CONFIG.types,
        { id: "legacy_type", name: "Legacy Type", archived: true },
      ],
    };
    const nextOrgConfig = mergeConfigSectionIntoOrgConfig({}, "bookingsConfig", value);
    const readBack = resolveConfigSection(def, nextOrgConfig.bookingsConfig);
    expect(readBack).toEqual(value);
    expect(readBack.types.find((t) => t.id === "legacy_type")?.archived).toBe(true);
  });

  it("round-trips a revenueCategoriesConfig section with a custom taxonomy and rules unchanged", () => {
    const def = CONFIG_REGISTRY.revenueCategoriesConfig;
    const value = {
      ...DEFAULT_REVENUE_CATEGORIES_CONFIG,
      categories: [
        ...DEFAULT_REVENUE_CATEGORIES_CONFIG.categories,
        { key: "hardware", label: "Hardware", treatment: "one_time" as const, spread: "lump_sum" as const, archived: false },
      ],
      rules: [
        { id: "r1", categoryKey: "hardware", scope: { match: "all" as const, rules: [{ field: "product_type", operator: "eq" as const, value: "hardware" }] } },
        ...DEFAULT_REVENUE_CATEGORIES_CONFIG.rules,
      ],
      noLineItemSplit: { recurringShare: 0.6 },
    };
    const nextOrgConfig = mergeConfigSectionIntoOrgConfig({}, "revenueCategoriesConfig", value);
    const readBack = resolveConfigSection(def, nextOrgConfig.revenueCategoriesConfig);
    expect(readBack).toEqual(value);
  });

  it("round-trips an archived revenueCategoriesConfig category unchanged (archived-not-deleted)", () => {
    const def = CONFIG_REGISTRY.revenueCategoriesConfig;
    const value = {
      ...DEFAULT_REVENUE_CATEGORIES_CONFIG,
      categories: [
        ...DEFAULT_REVENUE_CATEGORIES_CONFIG.categories,
        { key: "legacy_category", label: "Legacy Category", treatment: "recurring" as const, spread: "spread" as const, archived: true },
      ],
    };
    const nextOrgConfig = mergeConfigSectionIntoOrgConfig({}, "revenueCategoriesConfig", value);
    const readBack = resolveConfigSection(def, nextOrgConfig.revenueCategoriesConfig);
    expect(readBack).toEqual(value);
    expect(readBack.categories.find((c) => c.key === "legacy_category")?.archived).toBe(true);
  });

  it("round-trips a stageClassification section with custom overrides unchanged", () => {
    const def = CONFIG_REGISTRY.stageClassification;
    const value = { overrides: { appointmentscheduled: "open" as const, custom_won: "won" as const, custom_lost: "lost" as const } };
    const nextOrgConfig = mergeConfigSectionIntoOrgConfig({}, "stageClassification", value);
    const readBack = resolveConfigSection(def, nextOrgConfig.stageClassification);
    expect(readBack).toEqual(value);
  });

  it("round-trips an empty stageClassification.overrides unchanged", () => {
    const def = CONFIG_REGISTRY.stageClassification;
    const value = DEFAULT_STAGE_CLASSIFICATION;
    const nextOrgConfig = mergeConfigSectionIntoOrgConfig({}, "stageClassification", value);
    const readBack = resolveConfigSection(def, nextOrgConfig.stageClassification);
    expect(readBack).toEqual(value);
  });

  it("round-trips a forecastCategories section with a renamed and an archived category unchanged", () => {
    const def = CONFIG_REGISTRY.forecastCategories;
    const value = {
      categories: [
        { id: "COMMIT", label: "Commit", archived: false },
        { id: "MOST_LIKELY", label: "Most Likely", archived: false },
        { id: "PIPELINE", label: "Pipeline", archived: false },
        { id: "BEST_CASE", label: "Best Case (legacy)", archived: true },
      ],
    };
    const nextOrgConfig = mergeConfigSectionIntoOrgConfig({}, "forecastCategories", value);
    const readBack = resolveConfigSection(def, nextOrgConfig.forecastCategories);
    expect(readBack).toEqual(value);
    expect(readBack.categories.find((c) => c.id === "BEST_CASE")?.archived).toBe(true);
  });
});

// ─── Registry shape ────────────────────────────────────────────────

describe("CONFIG_REGISTRY", () => {
  it("registers all seventeen namespaces", () => {
    const keys = Object.keys(CONFIG_REGISTRY).sort();
    expect(keys).toEqual(
      [
        "arrConfig",
        "bookingsConfig",
        "dataQuality",
        "features",
        "fieldVisibility",
        "forecast",
        "forecastCategories",
        "modules",
        "nlq",
        "notificationTransport",
        "orgSettings",
        "quotaConfig",
        "revRec",
        "revenueCategoriesConfig",
        "roleViews",
        "stageClassification",
        "tags",
      ].sort()
    );
  });

  it("isConfigSectionKey recognizes registered keys and rejects unknown ones", () => {
    expect(isConfigSectionKey("arrConfig")).toBe(true);
    expect(isConfigSectionKey("orgSettings")).toBe(true);
    expect(isConfigSectionKey("not_a_real_section")).toBe(false);
  });

  it("every section's defaults independently parse against its own schema unchanged", () => {
    for (const def of Object.values(CONFIG_REGISTRY)) {
      const parsed = def.schema.safeParse(def.defaults);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data).toEqual(def.defaults);
      }
    }
  });
});

// Guards the cross-request / cross-test pollution class. Zod applies
// object `.default(...)`s BY REFERENCE, so before resolveConfigSection deep-cloned
// its result a resolved section shared nested references (e.g. policy.contractTerm)
// with the shared DEFAULT_* constants — a caller mutating its section corrupted the
// defaults for every later reader, which made contracted.test.ts's term-clamp
// assertion flaky (120000 instead of the clamped 0) depending on vitest worker order.
describe("resolveConfigSection — no shared-reference pollution", () => {
  it("hands out an independent deep copy so mutating a resolved section never corrupts shared defaults", () => {
    const def = CONFIG_REGISTRY.forecast;
    const first = resolveConfigSection(def, undefined) as {
      policy: { contractTerm: { maxMonths: number } };
    };
    expect(first.policy.contractTerm.maxMonths).toBe(84); // default contract-term clamp cap

    // Simulate a caller mutating its resolved config in place.
    first.policy.contractTerm.maxMonths = 999;

    // A subsequent resolve must be unaffected — it would read 999 if the section
    // shared references with the shared default, but reads the pristine 84.
    const second = resolveConfigSection(def, undefined) as {
      policy: { contractTerm: { maxMonths: number } };
    };
    expect(second.policy.contractTerm.maxMonths).toBe(84);
  });
});
