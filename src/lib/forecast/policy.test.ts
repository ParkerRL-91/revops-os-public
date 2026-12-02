import { describe, it, expect, vi, beforeEach } from "vitest";

const findFirstMock = vi.fn();
const appConfigFindFirstMock = vi.fn();

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      organizations: { findFirst: findFirstMock },
      appConfig: { findFirst: appConfigFindFirstMock },
    },
  },
  schema: {
    organizations: { id: "id", _name: "organizations" },
  },
}));

vi.mock("@/lib/db/schema", () => ({
  appConfig: { key: "key", _name: "app_config" },
}));

const {
  FORECAST_POLICY_DEFAULTS,
  getForecastPolicy,
  getStageMappings,
  resolveStageProbability,
  resolveStageCategory,
  getEffectiveContractedNrr,
} = await import("./policy");
const { resolveConfigSection, CONFIG_REGISTRY, DEFAULT_FORECAST_CONFIG } = await import("@/lib/config/registry");

beforeEach(() => {
  findFirstMock.mockReset();
  appConfigFindFirstMock.mockReset();
});

// ─── Guard 1: backward-compat / defaults-equivalence ─────────────

describe("getForecastPolicy — backward-compat guard", () => {
  it("resolves to FORECAST_POLICY_DEFAULTS verbatim when orgConfig has no forecast key", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const policy = await getForecastPolicy("org-1");
    expect(policy).toEqual(FORECAST_POLICY_DEFAULTS);
  });

  it("resolves to FORECAST_POLICY_DEFAULTS verbatim when orgConfig is null", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: null });
    const policy = await getForecastPolicy("org-1");
    expect(policy).toEqual(FORECAST_POLICY_DEFAULTS);
  });

  it("resolves stageMappings to {} when unset", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const mappings = await getStageMappings("org-1");
    expect(mappings).toEqual({});
  });
});

describe("resolveConfigSection — forecast round-trip guard", () => {
  const def = CONFIG_REGISTRY.forecast;

  it("round-trips a saved config unchanged", () => {
    const saved = {
      policy: {
        ...FORECAST_POLICY_DEFAULTS,
        pipeline: { defaultWinRate: 0.5, defaultTimeToCloseMonths: 20 },
      },
      stageMappings: { appointmentscheduled: { probability: 0.2, category: "PIPELINE" } },
      contractedNrr: 1.08,
    };
    const first = resolveConfigSection(def, saved);
    const second = resolveConfigSection(def, first);
    expect(second).toEqual(first);
    expect(first.policy.pipeline.defaultWinRate).toBe(0.5);
    expect(first.contractedNrr).toBe(1.08);
  });

  it("unknown top-level orgConfig keys are untouched by a section round-trip (write-path concern, not read)", () => {
    // resolveConfigSection only strips unknown keys WITHIN the section — the
    // section itself, once round-tripped, must be stable.
    const saved = { policy: FORECAST_POLICY_DEFAULTS, stageMappings: {}, contractedNrr: null };
    const first = resolveConfigSection(def, saved);
    const second = resolveConfigSection(def, first);
    expect(second).toEqual(first);
  });

  // ─── Guard 3: validation / safe-degradation ────────────────────

  it("falls back to full defaults on a malformed stored shape (never throws)", () => {
    const malformed = { policy: "not-an-object", stageMappings: 42, contractedNrr: "nope" };
    const result = resolveConfigSection(def, malformed);
    expect(result).toEqual(DEFAULT_FORECAST_CONFIG);
  });

  it("rejects an out-of-range contractedNrr from the stored shape by falling back to null", () => {
    // contractedNrr schema is `.min(0).max(5)` — a stored value outside that
    // range fails the whole-object parse, degrading the SECTION to defaults
    // (matching resolveConfigSection's documented safe-degradation behavior)
    // rather than reaching a computation with an invalid multiplier.
    const invalid = { policy: FORECAST_POLICY_DEFAULTS, stageMappings: {}, contractedNrr: 999 };
    const result = resolveConfigSection(def, invalid);
    expect(result).toEqual(DEFAULT_FORECAST_CONFIG);
  });

  it("stageMappings entries missing both probability and category still parse (both optional)", () => {
    const partial = { policy: FORECAST_POLICY_DEFAULTS, stageMappings: { foo: {} }, contractedNrr: null };
    const result = resolveConfigSection(def, partial);
    expect(result.stageMappings.foo).toEqual({});
  });
});

// ─── Stage mapping resolution (pure) ──────────────────────────────

describe("resolveStageProbability / resolveStageCategory", () => {
  it("returns undefined for an unmapped stage (never intercepts the fast-path)", () => {
    expect(resolveStageProbability("some_stage", {})).toBeUndefined();
    expect(resolveStageCategory("some_stage", {})).toBeUndefined();
  });

  it("returns the configured probability/category for a mapped stage", () => {
    const mappings = { appointmentscheduled: { probability: 0.15, category: "PIPELINE" } };
    expect(resolveStageProbability("appointmentscheduled", mappings)).toBe(0.15);
    expect(resolveStageCategory("appointmentscheduled", mappings)).toBe("PIPELINE");
  });
});

// ─── Guard 2 (fixture): org-scoped contracted NRR fixes the multi-tenant leak ──

describe("getEffectiveContractedNrr — org-scoped fallback chain", () => {
  it("falls back to 1.0 when nothing is set anywhere (today's hardcoded default)", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    appConfigFindFirstMock.mockResolvedValue(undefined);
    const nrr = await getEffectiveContractedNrr("org-1", null);
    expect(nrr).toBe(1.0);
  });

  it("falls back to the legacy global app_config row when no org default is set (pre-existing single-tenant value is preserved)", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    appConfigFindFirstMock.mockResolvedValue({ value: "1.05" });
    const nrr = await getEffectiveContractedNrr("org-1", null);
    expect(nrr).toBe(1.05);
  });

  it("an org-scoped default overrides the legacy global row (fixes the multi-tenant leak)", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: { forecast: { contractedNrr: 1.2 } } });
    appConfigFindFirstMock.mockResolvedValue({ value: "1.05" });
    const nrr = await getEffectiveContractedNrr("org-1", null);
    expect(nrr).toBe(1.2);
  });

  it("two different orgs can hold two different org-scoped defaults independently", async () => {
    appConfigFindFirstMock.mockResolvedValue({ value: "1.05" });

    findFirstMock.mockResolvedValue({ orgConfig: { forecast: { contractedNrr: 1.1 } } });
    const nrrA = await getEffectiveContractedNrr("org-a", null);

    findFirstMock.mockResolvedValue({ orgConfig: { forecast: { contractedNrr: 1.3 } } });
    const nrrB = await getEffectiveContractedNrr("org-b", null);

    expect(nrrA).toBe(1.1);
    expect(nrrB).toBe(1.3);
    expect(nrrA).not.toBe(nrrB);
  });

  it("a per-scenario override wins over both the org default and the legacy global row", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: { forecast: { contractedNrr: 1.2 } } });
    appConfigFindFirstMock.mockResolvedValue({ value: "1.05" });
    const nrr = await getEffectiveContractedNrr("org-1", 1.5);
    expect(nrr).toBe(1.5);
    // Neither fallback source should even need to be consulted for a set override.
  });
});
