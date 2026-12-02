import { describe, it, expect, vi } from "vitest";
import { buildDataQualityAlertPayload, dispatchAlert, type AlertConfig } from "./alert-dispatcher";
import type { NotificationPayload } from "./transports/types";

const { findFirstAlertMock } = vi.hoisted(() => ({
  findFirstAlertMock: vi.fn(async (_query: { where: unknown }) => undefined as unknown),
}));

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      automationAlerts: {
        findFirst: findFirstAlertMock,
      },
    },
    insert: vi.fn(() => ({ values: vi.fn(async () => undefined) })),
  },
  schema: { automationAlerts: { orgId: "orgId", sourceType: "sourceType", sourceId: "sourceId", sentAt: "sentAt", status: "status" } },
}));

// Mirrors real drizzle-orm semantics closely enough to assert the cooldown
// query's WHERE clause: `and(...)` filters out `undefined` conditions (as
// drizzle does), so a query built with a bare `undefined` in place of an
// `isNull(...)` condition is indistinguishable here from one that never
// filtered on sourceId at all — which is exactly the bug this test guards.
vi.mock("drizzle-orm", () => ({
  eq: vi.fn((field: string, value: unknown) => ({ __op: "eq", field, value })),
  and: vi.fn((...conditions: unknown[]) => ({ __op: "and", conditions: conditions.filter((c) => c !== undefined) })),
  gte: vi.fn((field: string, value: unknown) => ({ __op: "gte", field, value })),
  isNull: vi.fn((field: string) => ({ __op: "isNull", field })),
}));

const { sendEmailMock } = vi.hoisted(() => ({
  sendEmailMock: vi.fn(async (_payload: unknown, config: { emailRecipients?: string[] }) => {
    if (!config.emailRecipients || config.emailRecipients.length === 0) {
      return { success: false, status: "skipped" as const, error: "No email recipients configured" };
    }
    return { success: true, status: "sent" as const };
  }),
}));

vi.mock("./transports/email", () => ({
  sendEmail: sendEmailMock,
}));
vi.mock("./transports/slack", () => ({
  sendSlack: vi.fn(async () => ({ success: false, status: "skipped" as const, error: "No Slack webhook configured" })),
}));
vi.mock("./transports/in-app", () => ({
  sendInApp: vi.fn(async () => ({ success: true, status: "sent" as const })),
}));

describe("Alert Dispatcher", () => {
  describe("buildDataQualityAlertPayload", () => {
    it("builds a payload with correct fields", () => {
      const payload = buildDataQualityAlertPayload(
        "org-123", "check-456", "Deals missing amount",
        "error", 75, 25, 100
      );

      expect(payload.orgId).toBe("org-123");
      expect(payload.sourceType).toBe("data_quality");
      expect(payload.sourceId).toBe("check-456");
      expect(payload.severity).toBe("error");
      expect(payload.title).toContain("Deals missing amount");
      expect(payload.title).toContain("75%");
      expect(payload.message).toContain("25");
      expect(payload.message).toContain("100");
    });

    it("maps severity correctly", () => {
      const error = buildDataQualityAlertPayload("org", "c", "Test", "error", 50, 50, 100);
      expect(error.severity).toBe("error");

      const warning = buildDataQualityAlertPayload("org", "c", "Test", "warning", 70, 30, 100);
      expect(warning.severity).toBe("warning");

      const info = buildDataQualityAlertPayload("org", "c", "Test", "info", 90, 10, 100);
      expect(info.severity).toBe("info");
    });

    it("includes metadata with score and counts", () => {
      const payload = buildDataQualityAlertPayload("org", "c", "Test", "error", 80, 20, 100);
      expect(payload.metadata).toEqual({ score: 80, failed: 20, totalRecords: 100 });
    });

    it("handles zero failures", () => {
      const payload = buildDataQualityAlertPayload("org", "c", "Perfect", "info", 100, 0, 50);
      expect(payload.title).toContain("100%");
      expect(payload.title).toContain("0 failures");
    });

    it("handles zero total records", () => {
      const payload = buildDataQualityAlertPayload("org", "c", "Empty", "info", 0, 0, 0);
      expect(payload.metadata).toEqual({ score: 0, failed: 0, totalRecords: 0 });
    });
  });

  describe("AlertConfig type validation", () => {
    it("accepts valid config shapes", () => {
      const config: AlertConfig = {
        channels: ["email", "slack", "in_app"],
        severity: "fail",
        recipients: ["test@example.com"],
        cooldownMinutes: 30,
      };
      expect(config.channels).toHaveLength(3);
      expect(config.cooldownMinutes).toBe(30);
    });

    it("accepts minimal config", () => {
      const config: AlertConfig = {
        channels: ["in_app"],
        severity: "all",
      };
      expect(config.channels).toHaveLength(1);
      expect(config.recipients).toBeUndefined();
    });

    it("supports all severity thresholds", () => {
      const configs: AlertConfig[] = [
        { channels: ["email"], severity: "fail" },
        { channels: ["email"], severity: "warn_and_fail" },
        { channels: ["email"], severity: "all" },
      ];
      expect(configs).toHaveLength(3);
    });
  });

  describe("dispatchAlert recipient merge regression", () => {
    const payload: NotificationPayload = {
      orgId: "org-1",
      title: "Deal Lost: Acme",
      message: "Acme was lost",
      severity: "error",
      sourceType: "deal_lost",
      sourceId: "deal-1",
    };

    it("still emails alertConfig.recipients when transportConfig has an explicit undefined emailRecipients key (org email not configured)", async () => {
      sendEmailMock.mockClear();

      // Shape returned by loadOrgTransportConfig() for an org with no
      // email settings configured (Slack-only, or nothing at all) — an
      // explicit `emailRecipients: undefined` key, not a missing key.
      const transportConfigFromUnsetOrg = {
        slackWebhookUrl: undefined,
        emailFrom: undefined,
        emailRecipients: undefined,
      };

      const result = await dispatchAlert(
        payload,
        { channels: ["email"], severity: "all", recipients: ["alice@acme.com", "bob@acme.com"] },
        transportConfigFromUnsetOrg
      );

      expect(sendEmailMock).toHaveBeenCalledTimes(1);
      const [, configPassedToTransport] = sendEmailMock.mock.calls[0];
      expect(configPassedToTransport.emailRecipients).toEqual(["alice@acme.com", "bob@acme.com"]);
      expect(result.channels[0]).toMatchObject({ channel: "email", success: true, status: "sent" });
    });

    it("prefers transportConfig.emailRecipients when the org has actually configured org-level email", async () => {
      sendEmailMock.mockClear();

      const result = await dispatchAlert(
        payload,
        { channels: ["email"], severity: "all", recipients: ["alice@acme.com"] },
        { emailRecipients: ["org-level@acme.com"] }
      );

      const [, configPassedToTransport] = sendEmailMock.mock.calls[0];
      expect(configPassedToTransport.emailRecipients).toEqual(["org-level@acme.com"]);
      expect(result.channels[0]).toMatchObject({ channel: "email", success: true, status: "sent" });
    });

    it("still emails alertConfig.recipients when no transportConfig is passed at all", async () => {
      sendEmailMock.mockClear();

      const result = await dispatchAlert(
        payload,
        { channels: ["email"], severity: "all", recipients: ["alice@acme.com"] }
      );

      const [, configPassedToTransport] = sendEmailMock.mock.calls[0];
      expect(configPassedToTransport.emailRecipients).toEqual(["alice@acme.com"]);
      expect(result.channels[0]).toMatchObject({ channel: "email", success: true, status: "sent" });
    });
  });

  // Regression: the org-level Data Quality alert (no sourceId) must not be
  // suppressed just because a per-check alert (sourceId = a specific checkId)
  // fired within the cooldown window for the same org + sourceType. Before the
  // fix, `payload.sourceId ? eq(...) : undefined` dropped the sourceId condition
  // entirely when undefined, so the cooldown lookup matched ANY recent alert row
  // for the org/sourceType — including per-check ones — and silently suppressed
  // the org-level alert.
  describe("cooldown scoping by sourceId (org-level vs per-check alerts)", () => {
    const orgLevelPayload: NotificationPayload = {
      orgId: "org-1",
      title: "Data Quality: overall score dropped to 40%",
      message: "Overall data quality score is 40%, below the configured alert threshold of 60%.",
      severity: "warning",
      sourceType: "data_quality",
      // No sourceId — this is the org-level alert, not tied to one check.
    };

    it("builds the cooldown query with isNull(sourceId) when payload.sourceId is undefined, not a dropped condition", async () => {
      findFirstAlertMock.mockClear();
      findFirstAlertMock.mockResolvedValue(undefined);

      await dispatchAlert(
        orgLevelPayload,
        { channels: ["email"], severity: "all", recipients: ["alice@acme.com"] }
      );

      expect(findFirstAlertMock).toHaveBeenCalledTimes(1);
      const queryArg = findFirstAlertMock.mock.calls[0][0] as { where: { conditions: { __op: string; field?: string }[] } };
      const sourceIdCondition = queryArg.where.conditions.find(
        (c) => c.field === "sourceId"
      );
      expect(sourceIdCondition).toBeDefined();
      expect(sourceIdCondition?.__op).toBe("isNull");
    });

    it("dispatches the org-level alert even though a per-check alert for the same org/sourceType was sent moments ago", async () => {
      sendEmailMock.mockClear();
      // Simulate the real DB behavior: a per-check alert (sourceId set) exists
      // within cooldown, but the org-level query (sourceId IS NULL) does not
      // match it, so no recent alert is found for the org-level bucket.
      findFirstAlertMock.mockResolvedValueOnce(undefined);

      const result = await dispatchAlert(
        orgLevelPayload,
        { channels: ["email"], severity: "all", recipients: ["alice@acme.com"], cooldownMinutes: 60 }
      );

      expect(result.dispatched).toBe(true);
      expect(result.suppressed).toBeUndefined();
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
    });

    it("still suppresses the org-level alert on its own repeat within cooldown", async () => {
      sendEmailMock.mockClear();
      findFirstAlertMock.mockResolvedValueOnce({ id: "prior-org-level-alert", sourceId: null });

      const result = await dispatchAlert(
        orgLevelPayload,
        { channels: ["email"], severity: "all", recipients: ["alice@acme.com"], cooldownMinutes: 60 }
      );

      expect(result.dispatched).toBe(false);
      expect(result.suppressed).toBe(true);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });
  });
});
