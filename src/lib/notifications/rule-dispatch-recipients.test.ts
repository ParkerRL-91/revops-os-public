import { describe, it, expect, vi } from "vitest";

/**
 * Regression: `alerts.config` is where `recipients` is actually
 * persisted (see POST /api/alerts), but `loadEnabledRules` used to read
 * `row.recipients` — a column that doesn't exist — so email alert rules
 * always dispatched with `recipients: undefined` and silently never sent.
 */

const alertRows: Array<{
  id: string;
  enabled: boolean;
  channels: string[];
  config: Record<string, unknown>;
  type: string;
}> = [
  {
    id: "rule-1",
    enabled: true,
    channels: ["email"],
    type: "event_rule",
    config: { eventTypes: ["deal_lost"], severity: "all", recipients: ["alice@acme.com", "bob@acme.com"] },
  },
];

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      alerts: {
        findMany: vi.fn(async () => alertRows),
      },
    },
  },
  schema: { alerts: { orgId: "orgId", enabled: "enabled", type: "type" } },
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn(() => true),
  and: vi.fn(() => true),
}));

vi.mock("@/lib/automation/org-transport-config", () => ({
  loadOrgTransportConfig: vi.fn(async () => ({})),
}));

vi.mock("@/lib/automation/alert-dispatcher", () => ({
  dispatchAlert: vi.fn(async () => ({ dispatched: true, channels: [] })),
}));

import { dispatchRuleAlerts } from "./rule-dispatch";
import { dispatchAlert as dispatchAlertMock } from "@/lib/automation/alert-dispatcher";
import type { DetectedEvent } from "./event-detector";

describe("dispatchRuleAlerts recipients wiring", () => {
  it("passes the rule's config.recipients through to dispatchAlert", async () => {
    const event: DetectedEvent = {
      eventType: "deal_lost",
      severity: "error",
      entityType: "deals",
      entityId: "deal-1",
      title: "Deal Lost: Acme",
      details: {},
    };

    await dispatchRuleAlerts("org-1", [event]);

    const mockFn = dispatchAlertMock as unknown as ReturnType<typeof vi.fn>;
    expect(mockFn).toHaveBeenCalledTimes(1);
    const [, alertConfig] = mockFn.mock.calls[0];
    expect(alertConfig.recipients).toEqual(["alice@acme.com", "bob@acme.com"]);
  });
});
