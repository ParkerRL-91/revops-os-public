import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/env", () => ({ env: { RESEND_API_KEY: undefined, EMAIL_FROM: "RevOps OS <alerts@revops.local>" } }));

import { sendEmail } from "./email";
import type { NotificationPayload } from "./types";

const payload: NotificationPayload = {
  orgId: "org-1",
  title: "Test alert",
  message: "Something happened",
  severity: "error",
  sourceType: "data_quality",
};

describe("sendEmail", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = vi.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("returns status 'skipped' when no recipients are configured", async () => {
    const result = await sendEmail(payload, {});

    expect(result.success).toBe(false);
    expect(result.status).toBe("skipped");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("returns status 'skipped' when recipients exist but no API key is configured", async () => {
    const result = await sendEmail(payload, { emailRecipients: ["a@acme.com"] });

    expect(result.success).toBe(false);
    expect(result.status).toBe("skipped");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("returns status 'sent' when the Resend call succeeds", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true });

    const result = await sendEmail(payload, { emailRecipients: ["a@acme.com"], resendApiKey: "re_test" });

    expect(result.success).toBe(true);
    expect(result.status).toBe("sent");
  });

  it("returns status 'failed' when the Resend call errors", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 422,
      json: async () => ({ message: "invalid from address" }),
    });

    const result = await sendEmail(payload, { emailRecipients: ["a@acme.com"], resendApiKey: "re_test" });

    expect(result.success).toBe(false);
    expect(result.status).toBe("failed");
  });

  it("returns status 'failed' when fetch throws", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("network down"));

    const result = await sendEmail(payload, { emailRecipients: ["a@acme.com"], resendApiKey: "re_test" });

    expect(result.success).toBe(false);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("network down");
  });
});
