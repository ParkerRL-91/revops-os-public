import { describe, it, expect, vi } from "vitest";

let orgConfigFixture: Record<string, unknown> | null = null;

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      organizations: {
        findFirst: vi.fn(async () =>
          orgConfigFixture === null ? undefined : { id: "org-1", orgConfig: orgConfigFixture }
        ),
      },
    },
  },
  schema: { organizations: { id: "id" } },
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn(() => true),
}));

import { loadOrgTransportConfig } from "./org-transport-config";

describe("loadOrgTransportConfig", () => {
  it("maps orgConfig fields to TransportConfig", async () => {
    orgConfigFixture = {
      slackWebhookUrl: "https://hooks.slack.com/services/abc",
      emailFrom: "alerts@acme.com",
      emailRecipients: "alice@acme.com, bob@acme.com",
    };

    const config = await loadOrgTransportConfig("org-1");

    expect(config.slackWebhookUrl).toBe("https://hooks.slack.com/services/abc");
    expect(config.emailFrom).toBe("alerts@acme.com");
    expect(config.emailRecipients).toEqual(["alice@acme.com", "bob@acme.com"]);
  });

  it("returns undefined fields when orgConfig is empty", async () => {
    orgConfigFixture = {};

    const config = await loadOrgTransportConfig("org-1");

    expect(config.slackWebhookUrl).toBeUndefined();
    expect(config.emailFrom).toBeUndefined();
    expect(config.emailRecipients).toBeUndefined();
  });

  it("returns undefined fields when org has no orgConfig at all", async () => {
    orgConfigFixture = null;

    const config = await loadOrgTransportConfig("org-missing");

    expect(config).toEqual({ slackWebhookUrl: undefined, emailFrom: undefined, emailRecipients: undefined });
  });

  it("treats blank strings as unset", async () => {
    orgConfigFixture = { slackWebhookUrl: "  ", emailFrom: "", emailRecipients: "" };

    const config = await loadOrgTransportConfig("org-1");

    expect(config.slackWebhookUrl).toBeUndefined();
    expect(config.emailFrom).toBeUndefined();
    expect(config.emailRecipients).toBeUndefined();
  });

  it("trims and drops empty entries from the recipients list", async () => {
    orgConfigFixture = { emailRecipients: "alice@acme.com,, bob@acme.com ,  " };

    const config = await loadOrgTransportConfig("org-1");

    expect(config.emailRecipients).toEqual(["alice@acme.com", "bob@acme.com"]);
  });
});
