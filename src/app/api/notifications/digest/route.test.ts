import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { CRON_SECRET: "test" } }));
vi.mock("@/lib/db", () => ({ client: { unsafe: vi.fn() } }));
vi.mock("@/lib/notifications/email-templates", () => ({
  buildDigestEmailHtml: vi.fn(),
  buildDigestEmailSubject: vi.fn(),
}));
vi.mock("@/lib/automation/transports/email", () => ({ sendEmail: vi.fn() }));
vi.mock("@/lib/automation/org-transport-config", () => ({
  loadOrgTransportConfig: vi.fn(),
}));

const { toEventSummaries } = await import("./route");

describe("toEventSummaries (regression)", () => {
  const base = {
    title: "Deal went stale",
    severity: "warning",
    eventType: "deal_stale",
    entityType: "deal",
    entityId: "3021",
    details: {},
  };

  it("normalizes created_at when client.unsafe returns a string (the live 500)", () => {
    const rows = [{ ...base, createdAt: "2026-07-01T12:00:00.000Z" }];
    const out = toEventSummaries(rows);
    expect(out[0].createdAt).toBe("2026-07-01T12:00:00.000Z");
  });

  it("still handles created_at as a Date object", () => {
    const rows = [{ ...base, createdAt: new Date("2026-07-01T12:00:00.000Z") }];
    const out = toEventSummaries(rows);
    expect(out[0].createdAt).toBe("2026-07-01T12:00:00.000Z");
  });
});
