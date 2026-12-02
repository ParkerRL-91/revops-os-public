import { describe, it, expect, vi, beforeEach } from "vitest";

const findFirstMock = vi.fn();
const updateMock = vi.fn();
const logAuditEventMock = vi.fn();
const insertMock = vi.fn();
const selectMock = vi.fn(() => ({
  from: () => ({
    where: () => ({
      orderBy: () => ({
        limit: vi.fn().mockResolvedValue([]),
      }),
    }),
  }),
}));

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      organizations: {
        findFirst: findFirstMock,
      },
    },
    update: updateMock,
    select: selectMock,
    insert: insertMock,
  },
  schema: {
    organizations: { id: "id", _name: "organizations" },
    orgConfigRevisions: {
      id: "id",
      orgId: "org_id",
      sectionKey: "section_key",
      config: "config",
      version: "version",
      actorUserId: "actor_user_id",
      createdAt: "created_at",
      _name: "org_config_revisions",
    },
  },
}));

vi.mock("@/lib/quoting/seed", () => ({ seedQuotingForOrg: vi.fn(async () => undefined) }));

vi.mock("@/lib/audit", () => ({
  logAuditEvent: logAuditEventMock,
  AUDIT_ACTIONS: { SETTINGS_UPDATE: "settings.update" },
}));

const {
  CONFIG_REGISTRY,
  getOrgConfigSection,
  isConfigSectionKey,
  KNOWN_FEATURE_FLAGS,
  DEFAULT_FEATURES,
} = await import("./registry");
const { isFeatureEnabled } = await import("./features");
const { writeValidatedConfigSection } = await import("./write-section");
const {
  buildExportSections,
  planImport,
  CURRENT_EXPORT_FORMAT_VERSION,
} = await import("./import-export");
const { DEFAULT_ARR_CONFIG } = await import("@/lib/subscriptions/arr-config");
const { CONFIG_PRESETS, getConfigPreset } = await import("./presets");

const adminCtx = { orgId: "org-1", userId: "user-1", hubId: "hub-1", role: "admin" as const, ownerHubspotId: null };

beforeEach(() => {
  findFirstMock.mockReset();
  updateMock.mockReset();
  logAuditEventMock.mockReset();
  insertMock.mockReset();
  insertMock.mockReturnValue({ values: vi.fn().mockResolvedValue(undefined) });
  selectMock.mockClear();
});

// ─── Guard 1: backward-compat — features flag defaults to off, and adding
// the `features` section does not disturb any existing registered section.

describe("features — backward-compat guard", () => {
  it("registers `features` alongside the other sections", () => {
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

  it("every known flag defaults to false", () => {
    for (const flag of KNOWN_FEATURE_FLAGS) {
      expect(DEFAULT_FEATURES[flag]).toBe(false);
    }
  });

  it("isFeatureEnabled returns false for every unset flag when orgConfig has no features key", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    for (const flag of KNOWN_FEATURE_FLAGS) {
      await expect(isFeatureEnabled("org-1", flag)).resolves.toBe(false);
    }
  });

  it("isFeatureEnabled returns false for a flag key that was never registered", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: { features: { someOtherFlag: true } } });
    await expect(isFeatureEnabled("org-1", "totallyUnknownFlag")).resolves.toBe(false);
  });

  it("isFeatureEnabled returns true only once a flag is explicitly flipped on", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: { features: { configExportImport: true } } });
    await expect(isFeatureEnabled("org-1", "configExportImport")).resolves.toBe(true);
    await expect(isFeatureEnabled("org-1", "schemaSectionPanels")).resolves.toBe(false);
  });

  it("isFeatureEnabled degrades safely (false) on a malformed stored features value", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: { features: "not-an-object" } });
    await expect(isFeatureEnabled("org-1", "configExportImport")).resolves.toBe(false);
  });

  it("existing sections resolve identically to their previous defaults with `features` registered", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    await expect(getOrgConfigSection("org-1", "arrConfig")).resolves.toEqual(DEFAULT_ARR_CONFIG);
  });
});

// ─── Guard 2: export excludes secrets ──────────────────────────────

describe("buildExportSections — secrets-excluded guard", () => {
  it("never includes a section flagged containsSecrets", () => {
    const resolved = {
      arrConfig: DEFAULT_ARR_CONFIG,
      notificationTransport: { slackWebhookUrl: "https://hooks.slack.com/super-secret", emailFrom: "a@b.com", emailRecipients: "" },
    };
    const sections = buildExportSections(resolved);
    expect(sections.notificationTransport).toBeUndefined();
    expect(JSON.stringify(sections)).not.toContain("super-secret");
    expect(sections.arrConfig).toEqual(DEFAULT_ARR_CONFIG);
  });

  it("confirms notificationTransport is the section marked containsSecrets (sanity check on the registry, not just the helper)", () => {
    expect(CONFIG_REGISTRY.notificationTransport.containsSecrets).toBe(true);
    for (const [key, def] of Object.entries(CONFIG_REGISTRY)) {
      if (key !== "notificationTransport") expect(def.containsSecrets).toBeFalsy();
    }
  });
});

// ─── Guard 3: round-trip — export then import reproduces the same config ──

describe("export -> import round-trip guard", () => {
  it("a value exported and then diffed against itself is reported unchanged", () => {
    const resolved = { arrConfig: { ...DEFAULT_ARR_CONFIG, methodology: "hs_arr" as const } };
    const sections = buildExportSections(resolved);
    const bundle = { formatVersion: CURRENT_EXPORT_FORMAT_VERSION, exportedAt: new Date().toISOString(), sections };

    const plan = planImport(bundle, resolved);
    expect(plan.diffs).toEqual([{ key: "arrConfig", status: "unchanged", before: resolved.arrConfig, after: resolved.arrConfig }]);
    expect(plan.warnings).toEqual([]);
    expect(plan.applicable).toBe(true);
  });

  it("running planImport twice on the same bundle+current pair is idempotent", () => {
    const resolved = { orgSettings: DEFAULT_ARR_CONFIG };
    const bundle = { formatVersion: 1, exportedAt: "now", sections: { orgSettings: DEFAULT_ARR_CONFIG } };
    const once = planImport(bundle, resolved);
    const twice = planImport(bundle, resolved);
    expect(twice).toEqual(once);
  });

  it("a changed field is reported as status 'changed' with both before and after", () => {
    const resolved = { arrConfig: DEFAULT_ARR_CONFIG };
    const bundle = {
      formatVersion: 1,
      exportedAt: "now",
      sections: { arrConfig: { ...DEFAULT_ARR_CONFIG, methodology: "net_amount" } },
    };
    const plan = planImport(bundle, resolved);
    expect(plan.diffs[0]).toEqual({
      key: "arrConfig",
      status: "changed",
      before: DEFAULT_ARR_CONFIG,
      after: { ...DEFAULT_ARR_CONFIG, methodology: "net_amount" },
    });
  });

  it("a section absent from current resolved config is reported as 'new'", () => {
    const bundle = { formatVersion: 1, exportedAt: "now", sections: { arrConfig: DEFAULT_ARR_CONFIG } };
    const plan = planImport(bundle, {});
    expect(plan.diffs[0].status).toBe("new");
  });
});

// ─── Guard 4: version-guard — refuse a higher formatVersion ────────

describe("planImport — formatVersion guard", () => {
  it("marks a bundle with a higher formatVersion than the server as not applicable", () => {
    const bundle = { formatVersion: CURRENT_EXPORT_FORMAT_VERSION + 1, exportedAt: "now", sections: {} };
    const plan = planImport(bundle, {});
    expect(plan.applicable).toBe(false);
  });

  it("marks a bundle at or below the current formatVersion as applicable", () => {
    expect(planImport({ formatVersion: CURRENT_EXPORT_FORMAT_VERSION, exportedAt: "now", sections: {} }, {}).applicable).toBe(true);
    expect(planImport({ formatVersion: 0, exportedAt: "now", sections: {} }, {}).applicable).toBe(true);
  });
});

// ─── Guard 5: unknown sections are skipped with a warning, never a hard failure ──

describe("planImport — unknown-section guard", () => {
  it("skips an unrecognized section key and adds a warning instead of throwing", () => {
    const bundle = { formatVersion: 1, exportedAt: "now", sections: { notARealSection: { x: 1 } } };
    expect(() => planImport(bundle, {})).not.toThrow();
    const plan = planImport(bundle, {});
    expect(plan.diffs).toEqual([]);
    expect(plan.warnings).toEqual([{ key: "notARealSection", message: expect.stringContaining("Unknown section") }]);
  });

  it("skips a secret-bearing section even if present in the bundle, with a warning", () => {
    const bundle = {
      formatVersion: 1,
      exportedAt: "now",
      sections: { notificationTransport: { slackWebhookUrl: "https://evil.example/hook" } },
    };
    const plan = planImport(bundle, {});
    expect(plan.diffs).toEqual([]);
    expect(plan.warnings[0].key).toBe("notificationTransport");
  });
});

// ─── Guard 6: import is merge-based (never clears sections it doesn't carry) ──

describe("writeValidatedConfigSection via import — merge-only guard", () => {
  it("importing one section leaves other stored orgConfig sections untouched", async () => {
    findFirstMock.mockResolvedValue({
      orgConfig: { roleViews: { rep: { hiddenPages: ["/x"] } }, arrConfig: { methodology: "hs_arr" } },
    });
    const whereMock = vi.fn().mockResolvedValue(undefined);
    const setMock = vi.fn().mockReturnValue({ where: whereMock });
    updateMock.mockReturnValue({ set: setMock });

    const result = await writeValidatedConfigSection({
      ctx: adminCtx,
      key: "arrConfig",
      partial: { methodology: "net_amount" },
    });

    expect(result.ok).toBe(true);
    const setArg = setMock.mock.calls[0][0];
    expect(setArg.orgConfig.roleViews).toEqual({ rep: { hiddenPages: ["/x"] } });
    expect(setArg.orgConfig.arrConfig.methodology).toBe("net_amount");
  });

  it("importing a section only overlays the carried fields — untouched fields keep their current value", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: { arrConfig: { methodology: "hs_arr", renewingSoonDays: 45 } } });
    const whereMock = vi.fn().mockResolvedValue(undefined);
    const setMock = vi.fn().mockReturnValue({ where: whereMock });
    updateMock.mockReturnValue({ set: setMock });

    const result = await writeValidatedConfigSection({
      ctx: adminCtx,
      key: "arrConfig",
      partial: { methodology: "net_amount" },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      const merged = result.merged as { renewingSoonDays: number; methodology: string };
      expect(merged.renewingSoonDays).toBe(45);
      expect(merged.methodology).toBe("net_amount");
    }
  });
});

// ─── Guard 7: validation — malformed section content is rejected, never persisted ──

describe("import validation guard", () => {
  it("writeValidatedConfigSection rejects an invalid enum from an imported section", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });

    const result = await writeValidatedConfigSection({
      ctx: adminCtx,
      key: "arrConfig",
      partial: { methodology: "not_a_real_methodology" },
    });

    expect(result.ok).toBe(false);
    expect(updateMock).not.toHaveBeenCalled();
  });
});

// ─── Guard 8: audit — every applied import section fires logAuditEvent ────

describe("import audit guard", () => {
  it("applying an imported section fires logAuditEvent with actor and before/after", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const whereMock = vi.fn().mockResolvedValue(undefined);
    const setMock = vi.fn().mockReturnValue({ where: whereMock });
    updateMock.mockReturnValue({ set: setMock });

    await writeValidatedConfigSection({ ctx: adminCtx, key: "features", partial: { configExportImport: true } });

    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        userId: "user-1",
        entityType: "features",
        changes: expect.objectContaining({
          features: expect.objectContaining({
            before: expect.objectContaining({ configExportImport: false }),
            after: expect.objectContaining({ configExportImport: true }),
          }),
        }),
      })
    );
  });
});

// ─── Presets — applied through the same import path, no bespoke apply code ──

describe("bundled presets", () => {
  it("ships exactly two presets", () => {
    expect(CONFIG_PRESETS).toHaveLength(2);
  });

  it("every preset's bundle is at the current formatVersion and contains only known, non-secret sections", () => {
    for (const preset of CONFIG_PRESETS) {
      expect(preset.bundle.formatVersion).toBeLessThanOrEqual(CURRENT_EXPORT_FORMAT_VERSION);
      for (const key of Object.keys(preset.bundle.sections)) {
        expect(isConfigSectionKey(key)).toBe(true);
        if (isConfigSectionKey(key)) {
          expect(CONFIG_REGISTRY[key].containsSecrets).toBeFalsy();
        }
      }
    }
  });

  it("every preset's section values validate against the live registry schema", () => {
    for (const preset of CONFIG_PRESETS) {
      for (const [key, value] of Object.entries(preset.bundle.sections)) {
        if (!isConfigSectionKey(key)) continue;
        const parsed = CONFIG_REGISTRY[key].schema.safeParse(value);
        expect(parsed.success).toBe(true);
      }
    }
  });

  it("getConfigPreset resolves a known id and returns undefined for an unknown one", () => {
    expect(getConfigPreset("saas-arr-starter")?.name).toBe("SaaS ARR starter");
    expect(getConfigPreset("services-one-time-starter")?.name).toBe("Services / one-time starter");
    expect(getConfigPreset("not-a-real-preset")).toBeUndefined();
  });

  it("a preset applied through planImport reports a full diff with no warnings", () => {
    const preset = getConfigPreset("saas-arr-starter")!;
    const plan = planImport(preset.bundle, {});
    expect(plan.applicable).toBe(true);
    expect(plan.warnings).toEqual([]);
    expect(plan.diffs.map((d) => d.key)).toEqual(["arrConfig"]);
  });
});
