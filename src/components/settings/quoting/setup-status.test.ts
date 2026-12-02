import { describe, expect, it } from "vitest";
import { chainToDraft, deriveSetupSteps, draftToChain, slugifySectionId, validateChainDraft, type SetupInput } from "./setup-status";

const READY: SetupInput = {
  sections: [{ active: true }, { active: false }],
  templates: [{ active: true, isDefault: true }],
  hasLogo: true,
  settings: { configured: true, chain: [{ role: "manager" }], accessMode: "TEAMS" },
};

describe("deriveSetupSteps", () => {
  it("marks every step done from real data", () => {
    const steps = deriveSetupSteps(READY);
    expect(steps.map((s) => s.key)).toEqual(["sections", "template", "branding", "approvals", "access"]);
    expect(steps.every((s) => s.done)).toBe(true);
  });

  it("leaves a fresh org with nothing done and says what is missing", () => {
    const steps = deriveSetupSteps({
      sections: [],
      templates: [],
      hasLogo: false,
      settings: { configured: false, chain: [], accessMode: "OPEN" },
    });
    expect(steps.some((s) => s.done)).toBe(false);
    expect(steps.every((s) => s.detail.length > 10)).toBe(true);
  });

  it("does not count inactive sections or an inactive default template", () => {
    const steps = deriveSetupSteps({
      ...READY,
      sections: [{ active: false }],
      templates: [{ active: false, isDefault: true }],
    });
    expect(steps.find((s) => s.key === "sections")?.done).toBe(false);
    expect(steps.find((s) => s.key === "template")?.done).toBe(false);
  });

  it("requires at least one chain step for approvals", () => {
    const steps = deriveSetupSteps({ ...READY, settings: { ...READY.settings, chain: [] } });
    expect(steps.find((s) => s.key === "approvals")?.done).toBe(false);
  });

  it("treats the access mode as set only after settings were saved once", () => {
    const steps = deriveSetupSteps({ ...READY, settings: { configured: false, chain: [], accessMode: "OPEN" } });
    expect(steps.find((s) => s.key === "access")?.done).toBe(false);
  });
});

describe("approval chain drafts", () => {
  it("round-trips the three step shapes", () => {
    const chain = [{ approverUserId: "u1" }, { anyOf: ["u2", "u3"] }, { role: "manager" as const }];
    expect(draftToChain(chainToDraft(chain))).toEqual(chain);
  });

  it("rejects a step with no approver and an any-of group with fewer than two people", () => {
    expect(validateChainDraft([{ kind: "user", userIds: [] }])).toMatch(/Step 1/);
    expect(validateChainDraft([{ kind: "user", userIds: ["u1"] }, { kind: "anyOf", userIds: ["u2"] }])).toMatch(/Step 2/);
  });

  it("accepts an empty chain and the manager role step", () => {
    expect(validateChainDraft([])).toBeNull();
    expect(validateChainDraft([{ kind: "manager", userIds: [] }])).toBeNull();
  });
});

describe("slugifySectionId", () => {
  it("makes a slug the section route accepts", () => {
    expect(slugifySectionId("  UK Standard Terms (2026)! ")).toBe("uk-standard-terms-2026");
    expect(slugifySectionId("---")).toBe("");
  });
});

describe("guided steps for section rules, variables and pricing", () => {
  const extended = { variables: [{ active: true }], pricingRules: [{ active: true }] };
  it("adds the three steps in order when the guide loads their data", () => {
    const steps = deriveSetupSteps({ ...READY, sections: [{ active: true, hasRule: true }], extended });
    expect(steps.map((s) => s.key)).toEqual(["sections", "section-rule", "variables", "template", "branding", "pricing", "approvals", "access"]);
    expect(steps.every((s) => s.done)).toBe(true);
  });

  it("omits the pricing step when pricing is off", () => {
    const steps = deriveSetupSteps({ ...READY, extended: { ...extended, pricingRules: null } });
    expect(steps.map((s) => s.key)).not.toContain("pricing");
  });

  it("reads done from saved data: inactive rules, inactive variables and rules on inactive sections do not count", () => {
    const steps = deriveSetupSteps({
      ...READY,
      sections: [{ active: false, hasRule: true }, { active: true, hasRule: false }],
      extended: { variables: [{ active: false }], pricingRules: [{ active: false }] },
    });
    for (const key of ["section-rule", "variables", "pricing"]) {
      const step = steps.find((s) => s.key === key)!;
      expect(step.done, key).toBe(false);
      expect(step.detail.length).toBeGreaterThan(40);
    }
  });
});


describe("price book guide step", () => {
  const base: SetupInput = {
    sections: [],
    templates: [],
    hasLogo: false,
    settings: { configured: false, chain: [], accessMode: "OPEN" },
    extended: { variables: [], pricingRules: [], priceBookEntries: [] },
  };
  const step = (entries: { active: boolean }[] | null) =>
    deriveSetupSteps({ ...base, extended: { variables: [], pricingRules: entries === null ? null : [], priceBookEntries: entries } }).find((s) => s.key === "price-book");

  it("is hidden while pricing is off", () => {
    expect(step(null)).toBeUndefined();
  });

  it("is open with no entry, and still open when entries are saved but none is active", () => {
    expect(step([])).toMatchObject({ done: false });
    expect(step([{ active: false }, { active: false }])).toMatchObject({ done: false, detail: expect.stringMatching(/2 price book entries are saved but none is active/) });
  });

  it("is done once an entry is active, read from the entries themselves", () => {
    expect(step([{ active: true }, { active: false }])).toMatchObject({ done: true, detail: "1 price book entry prices products by default." });
  });
});

describe("deriveSetupSteps: the products step", () => {
  const ext = { variables: [], pricingRules: null };

  it("is left out when the product library was not checked", () => {
    expect(deriveSetupSteps({ ...READY, extended: ext }).some((s) => s.key === "products")).toBe(false);
  });

  it("is done once the live library has a product, and sits before pricing", () => {
    const steps = deriveSetupSteps({ ...READY, extended: { ...ext, pricingRules: [], productCount: 3 } });
    const step = steps.find((s) => s.key === "products");
    expect(step).toMatchObject({ done: true, detail: "The HubSpot product library has 3 products for quotes." });
    expect(steps.findIndex((s) => s.key === "products")).toBeLessThan(steps.findIndex((s) => s.key === "pricing"));
  });

  it("is not done with an empty library and says how to add one", () => {
    const step = deriveSetupSteps({ ...READY, extended: { ...ext, productCount: 0 } }).find((s) => s.key === "products");
    expect(step?.done).toBe(false);
    expect(step?.detail).toMatch(/Create your first product/);
  });

  it("is not done, and says so, when the library could not be read", () => {
    const step = deriveSetupSteps({ ...READY, extended: { ...ext, productCount: null } }).find((s) => s.key === "products");
    expect(step?.done).toBe(false);
    expect(step?.detail).toMatch(/could not be read/);
  });
});
