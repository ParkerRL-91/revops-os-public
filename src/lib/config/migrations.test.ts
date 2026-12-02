import { describe, it, expect, vi, beforeEach } from "vitest";
import type { OnboardingStep } from "@/lib/onboarding/state";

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
  getSchemaVersion,
  stampSchemaVersion,
  CURRENT_SCHEMA_VERSION,
} = await import("./registry");

const { getUserOnboardingState, createInitialState } = await import("@/lib/onboarding/state");

beforeEach(() => {
  findFirstMock.mockReset();
});

// ─── schemaVersion — absent means version 0 ────────────────────────
// Guard: an org with `_meta` absent resolves as version 0 with unchanged
// output. This is the backward-compatibility test for schema evolution
// today's orgs (no `_meta` key at all) must never be treated as "on an old
// version that needs upgrading" in a way that changes what they see.

describe("getSchemaVersion — version-0 guard", () => {
  it("resolves to 0 when orgConfig has no _meta key", () => {
    expect(getSchemaVersion({})).toBe(0);
  });

  it("resolves to 0 when orgConfig is null or undefined", () => {
    expect(getSchemaVersion(null)).toBe(0);
    expect(getSchemaVersion(undefined)).toBe(0);
  });

  it("resolves to 0 when _meta exists but schemaVersion is missing or malformed", () => {
    expect(getSchemaVersion({ _meta: {} })).toBe(0);
    expect(getSchemaVersion({ _meta: { schemaVersion: "not-a-number" } })).toBe(0);
    expect(getSchemaVersion({ _meta: null })).toBe(0);
  });

  it("reads a stamped numeric schemaVersion", () => {
    expect(getSchemaVersion({ _meta: { schemaVersion: 1 } })).toBe(1);
  });

  it("stampSchemaVersion sets the current version without disturbing other orgConfig keys", () => {
    const stamped = stampSchemaVersion({ arrConfig: { methodology: "hs_arr" } });
    expect(getSchemaVersion(stamped)).toBe(CURRENT_SCHEMA_VERSION);
    expect(stamped.arrConfig).toEqual({ methodology: "hs_arr" });
  });
});

// An org with `_meta` entirely absent must resolve every registered section
// to its unchanged, previous default output — schemaVersion tracking is
// purely additive and must not perturb the resolved value for any section.
describe("getOrgConfigSection — _meta-absent guard (unchanged output)", () => {
  it("resolves arrConfig identically whether or not orgConfig carries _meta", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: { arrConfig: { methodology: "hs_arr" } } });
    const withoutMeta = await getOrgConfigSection("org-1", "arrConfig");

    findFirstMock.mockResolvedValue({
      orgConfig: { arrConfig: { methodology: "hs_arr" }, _meta: { schemaVersion: 1 } },
    });
    const withMeta = await getOrgConfigSection("org-1", "arrConfig");

    expect(withMeta).toEqual(withoutMeta);
  });
});

// ─── dataQuality.categories "format" → "validity" read-time migration ──
// Guard: a section with a declared migrate(old) upgrades a captured legacy
// fixture to the current shape at read time, idempotently.

describe("dataQuality migrate — format→validity read-time migration", () => {
  const legacyFixture = {
    categories: {
      completeness: { enabled: true, severity: "error" as const, weight: 30 },
      format: { enabled: false, severity: "info" as const, weight: 99 },
      uniqueness: { enabled: true, severity: "error" as const, weight: 15 },
    },
    alertChannels: { email: true, slack: false, in_app: true },
    alertThreshold: 60,
  };

  it("renames the legacy format key to validity, preserving its override values", () => {
    const def = CONFIG_REGISTRY.dataQuality;
    const migrated = def.migrate!(legacyFixture) as typeof legacyFixture;

    expect(migrated.categories).not.toHaveProperty("format");
    expect((migrated.categories as Record<string, unknown>).validity).toEqual({
      enabled: false,
      severity: "info",
      weight: 99,
    });
    // Unrelated categories and fields round-trip untouched.
    expect(migrated.categories.completeness).toEqual(legacyFixture.categories.completeness);
    expect(migrated.categories.uniqueness).toEqual(legacyFixture.categories.uniqueness);
    expect(migrated.alertThreshold).toBe(60);
  });

  it("running the migration twice (idempotent) yields the same result", () => {
    const def = CONFIG_REGISTRY.dataQuality;
    const once = def.migrate!(legacyFixture);
    const twice = def.migrate!(once);
    expect(twice).toEqual(once);
  });

  it("resolveConfigSection applies the migration before schema validation, end to end", () => {
    const def = CONFIG_REGISTRY.dataQuality;
    const resolved = resolveConfigSection(def, legacyFixture);
    expect(resolved.categories).not.toHaveProperty("format");
    expect(resolved.categories.validity).toEqual({ enabled: false, severity: "info", weight: 99 });
  });

  it("a validity-only shape (already current) round-trips unchanged — no format key to migrate", () => {
    const def = CONFIG_REGISTRY.dataQuality;
    const current = {
      categories: { validity: { enabled: true, severity: "warning" as const, weight: 15 } },
      alertChannels: { email: false, slack: false, in_app: true },
      alertThreshold: 80,
    };
    expect(def.migrate!(current)).toEqual(current);
  });

  it("validity wins if both format and validity happen to be present", () => {
    const def = CONFIG_REGISTRY.dataQuality;
    const both = {
      categories: {
        format: { enabled: false, severity: "info" as const, weight: 1 },
        validity: { enabled: true, severity: "error" as const, weight: 50 },
      },
    };
    const migrated = def.migrate!(both) as { categories: Record<string, unknown> };
    expect(migrated.categories.validity).toEqual({ enabled: true, severity: "error", weight: 50 });
    expect(migrated.categories).not.toHaveProperty("format");
  });

  it("degrades safely (no-op) on malformed input rather than throwing", () => {
    const def = CONFIG_REGISTRY.dataQuality;
    expect(() => def.migrate!(null)).not.toThrow();
    expect(() => def.migrate!("a string")).not.toThrow();
    expect(() => def.migrate!(123)).not.toThrow();
    expect(() => def.migrate!({ categories: "not-an-object" })).not.toThrow();
    expect(def.migrate!(null)).toBe(null);
  });
});

// ─── Onboarding byUser legacy fallback — grandfathered version-0 example ──
// The onboarding config (org_config.onboarding) predates the registry and is
// intentionally NOT a registered CONFIG_REGISTRY section (it is per-user,
// not an admin-settings section — see src/lib/onboarding/state.ts). It is
// the canonical prior-art example
// of a version-0 read-time migration: `getUserOnboardingState` already does
// exactly what a `migrate` hook does — given a legacy org-wide shape (no
// byUser key), it derives the current per-user shape at read time, purely
// and idempotently, without deleting the legacy fields. These tests pin
// that behavior as the worked example.

describe("onboarding byUser fallback — grandfathered version-0 migration example", () => {
  const legacyOrgWideFixture = {
    completedSteps: ["welcome", "connect-hubspot", "configure-pipeline", "select-metrics"] as OnboardingStep[],
    currentStep: "done" as const,
    startedAt: "2025-01-01T00:00:00.000Z",
    completedAt: "2025-01-02T00:00:00.000Z" as string | null,
    skippedSteps: [] as OnboardingStep[],
  };

  it("derives a per-user state from a legacy org-wide completed record without a byUser key", () => {
    const state = getUserOnboardingState(legacyOrgWideFixture, "user-1");
    expect(state.completedAt).toBe(legacyOrgWideFixture.completedAt);
    expect(state.currentStep).toBe("done");
  });

  it("is idempotent: resolving the same legacy fixture twice yields the same per-user state", () => {
    const first = getUserOnboardingState(legacyOrgWideFixture, "user-1");
    const second = getUserOnboardingState(legacyOrgWideFixture, "user-1");
    expect(second).toEqual(first);
  });

  it("never mutates the legacy fixture — the read-time derivation is pure", () => {
    const before = JSON.stringify(legacyOrgWideFixture);
    getUserOnboardingState(legacyOrgWideFixture, "user-1");
    expect(JSON.stringify(legacyOrgWideFixture)).toBe(before);
  });

  it("a fresh org (no legacy record, no byUser record) still starts a new user cleanly", () => {
    const state = getUserOnboardingState(undefined, "user-1");
    const fresh = createInitialState();
    expect(state.completedSteps).toEqual(fresh.completedSteps);
    expect(state.currentStep).toBe(fresh.currentStep);
    expect(state.completedAt).toBe(fresh.completedAt);
    expect(state.skippedSteps).toEqual(fresh.skippedSteps);
  });
});
