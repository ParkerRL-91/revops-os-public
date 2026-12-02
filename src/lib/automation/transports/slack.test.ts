import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/env", () => ({ env: { SLACK_WEBHOOK_URL: undefined } }));

import { sendSlack } from "./slack";
import type { NotificationPayload } from "./types";

const payload: NotificationPayload = {
  orgId: "org-1",
  title: "Test alert",
  message: "Something happened",
  severity: "warning",
  sourceType: "data_quality",
};

describe("sendSlack", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = vi.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("returns status 'skipped' when no webhook URL is configured", async () => {
    const result = await sendSlack(payload, {});

    expect(result.success).toBe(false);
    expect(result.status).toBe("skipped");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("returns status 'sent' when the webhook call succeeds", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true });

    const result = await sendSlack(payload, { slackWebhookUrl: "https://hooks.slack.com/services/abc" });

    expect(result.success).toBe(true);
    expect(result.status).toBe("sent");
  });

  it("returns status 'failed' when the webhook call errors", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => "server error",
    });

    const result = await sendSlack(payload, { slackWebhookUrl: "https://hooks.slack.com/services/abc" });

    expect(result.success).toBe(false);
    expect(result.status).toBe("failed");
  });

  it("returns status 'failed' when fetch throws", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("network down"));

    const result = await sendSlack(payload, { slackWebhookUrl: "https://hooks.slack.com/services/abc" });

    expect(result.success).toBe(false);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("network down");
  });
});
