import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { postDigestToSlack } from "./slack-digest";

describe("postDigestToSlack", () => {
  let originalFetch: typeof global.fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("posts the blocks payload to the webhook URL and reports success", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, text: () => Promise.resolve("") });
    global.fetch = fetchMock as unknown as typeof global.fetch;

    const blocks = [{ type: "header", text: { type: "plain_text", text: "Weekly RevOps Digest" } }];
    const result = await postDigestToSlack("https://hooks.slack.com/services/test", blocks);

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://hooks.slack.com/services/test",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ blocks }),
      })
    );
  });

  it("returns a descriptive error when the webhook responds with a non-2xx status", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 404, text: () => Promise.resolve("no_service") });
    global.fetch = fetchMock as unknown as typeof global.fetch;

    const result = await postDigestToSlack("https://hooks.slack.com/services/bad", []);

    expect(result.success).toBe(false);
    expect(result.error).toContain("404");
    expect(result.error).toContain("no_service");
  });

  it("returns an error when fetch throws (network failure)", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("network unreachable"));
    global.fetch = fetchMock as unknown as typeof global.fetch;

    const result = await postDigestToSlack("https://hooks.slack.com/services/down", []);

    expect(result.success).toBe(false);
    expect(result.error).toBe("network unreachable");
  });
});
