import { describe, it, expect } from "vitest";
import { computeConfigUsage, summarizeConfigUsage } from "./usage";
import { CONFIG_REGISTRY } from "./registry";

const ALL_KEYS = Object.keys(CONFIG_REGISTRY);

describe("computeConfigUsage", () => {
  it("reports every registered section as not-set for an org with no orgConfig", () => {
    const usage = computeConfigUsage(null);
    expect(usage).toHaveLength(ALL_KEYS.length);
    expect(usage.every((u) => u.isSet === false)).toBe(true);
  });

  it("reports every registered section as not-set for an org with an empty orgConfig object", () => {
    const usage = computeConfigUsage({});
    expect(usage.every((u) => u.isSet === false)).toBe(true);
  });

  it("reports a nested section as set once its key holds a non-empty object", () => {
    const usage = computeConfigUsage({ revRec: { defaultMethod: "front_loaded" } });
    const revRec = usage.find((u) => u.key === "revRec");
    expect(revRec?.isSet).toBe(true);
  });

  it("does not treat a stored value that resolves to exactly the default as set", () => {
    // tags.registry: [] is DEFAULT_TAGS_CONFIG itself (e.g. after a PUT that
    // writes the section back to its own default shape) -> not set.
    // quotaConfig: {} resolves to the full quotaConfig default -> not set.
    const usage = computeConfigUsage({ tags: { registry: [] }, quotaConfig: {} });
    expect(usage.find((u) => u.key === "quotaConfig")?.isSet).toBe(false);
    expect(usage.find((u) => u.key === "tags")?.isSet).toBe(false);
  });

  it("treats a stored value that resolves differently from the default as set", () => {
    const usage = computeConfigUsage({
      tags: { registry: [{ key: "hot", label: "Hot", color: "#ff0000" }] },
    });
    expect(usage.find((u) => u.key === "tags")?.isSet).toBe(true);
  });

  it("treats the flat notificationTransport section as set only when one of its legacy top-level keys is non-empty", () => {
    const unset = computeConfigUsage({});
    expect(unset.find((u) => u.key === "notificationTransport")?.isSet).toBe(false);

    const setViaSlack = computeConfigUsage({ slackWebhookUrl: "https://hooks.slack.com/x" });
    expect(setViaSlack.find((u) => u.key === "notificationTransport")?.isSet).toBe(true);

    const setViaEmail = computeConfigUsage({ emailRecipients: "a@example.com" });
    expect(setViaEmail.find((u) => u.key === "notificationTransport")?.isSet).toBe(true);

    const emptyString = computeConfigUsage({ emailRecipients: "" });
    expect(emptyString.find((u) => u.key === "notificationTransport")?.isSet).toBe(false);
  });

  it("does not let a flat section's presence leak into unrelated sections", () => {
    const usage = computeConfigUsage({ slackWebhookUrl: "https://hooks.slack.com/x" });
    expect(usage.find((u) => u.key === "orgSettings")?.isSet).toBe(false);
    expect(usage.find((u) => u.key === "revRec")?.isSet).toBe(false);
  });

  it("carries each section's registered description through unchanged", () => {
    const usage = computeConfigUsage({});
    const revRec = usage.find((u) => u.key === "revRec");
    expect(revRec?.description).toBe(CONFIG_REGISTRY.revRec.description);
  });
});

describe("summarizeConfigUsage", () => {
  it("counts zero configured sections for a brand-new org", () => {
    const summary = summarizeConfigUsage({});
    expect(summary.totalSections).toBe(ALL_KEYS.length);
    expect(summary.configuredSections).toBe(0);
    expect(summary.sections).toHaveLength(ALL_KEYS.length);
  });

  it("counts exactly the sections whose resolved value differs from the default", () => {
    const summary = summarizeConfigUsage({
      revRec: { defaultMethod: "back_loaded" },
      bookingsConfig: { fallbackTypeId: "renewal" },
      // quotaConfig: {} resolves to exactly the registered default -> not counted.
      quotaConfig: {},
    });
    expect(summary.configuredSections).toBe(2);
  });
});
