// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { HubSpotApiError, HubSpotAuthError } from "@/lib/hubspot/client";
import { AttachError, attachWithRetry, slugifyQuoteTitle } from "./attach";

const noSleep = async () => {};

describe("attachWithRetry", () => {
  it("retries a transient failure and returns the eventual result", async () => {
    const op = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new HubSpotApiError("HubSpot API error 502", 502))
      .mockResolvedValueOnce("ok");
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    await expect(attachWithRetry(op, { sleep })).resolves.toBe("ok");
    expect(op).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("backs off exponentially between attempts", async () => {
    const op = vi.fn<() => Promise<string>>().mockRejectedValue(new HubSpotApiError("boom", 500));
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    await expect(attachWithRetry(op, { sleep, maxAttempts: 4, baseDelayMs: 100 })).rejects.toBeInstanceOf(AttachError);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([100, 200, 400]);
  });

  it("throws a typed AttachError after the attempts are exhausted", async () => {
    const op = vi.fn<() => Promise<string>>().mockRejectedValue(new HubSpotApiError("HubSpot API error 503", 503));
    const err = await attachWithRetry(op, { sleep: noSleep, maxAttempts: 3 }).catch((e) => e);
    expect(err).toBeInstanceOf(AttachError);
    expect(err).toMatchObject({ code: "attach_failed", attempts: 3 });
    expect(op).toHaveBeenCalledTimes(3);
  });

  it("does not retry an auth failure or a client error", async () => {
    const auth = vi.fn<() => Promise<string>>().mockRejectedValue(new HubSpotAuthError("expired"));
    await expect(attachWithRetry(auth, { sleep: noSleep })).rejects.toMatchObject({ code: "auth", attempts: 1 });
    expect(auth).toHaveBeenCalledTimes(1);

    const forbidden = vi.fn<() => Promise<string>>().mockRejectedValue(new HubSpotApiError("HubSpot API error 403: missing scope files", 403));
    await expect(attachWithRetry(forbidden, { sleep: noSleep })).rejects.toMatchObject({ code: "attach_failed", attempts: 1 });
    expect(forbidden).toHaveBeenCalledTimes(1);
  });
});

describe("slugifyQuoteTitle", () => {
  it("makes a filename-safe slug and falls back to quote", () => {
    expect(slugifyQuoteTitle("O'Brien & Sons — Advanced")).toBe("o-brien-sons-advanced");
    expect(slugifyQuoteTitle("!!!")).toBe("quote");
  });
});

describe("attachWithRetry keeps HubSpot error text out of AttachError", () => {
  const SENTINEL = "SENTINEL_BODY_xyz";
  const raw = (status: number) => new HubSpotApiError(`HubSpot API error ${status}: {"message":"${SENTINEL}"}`, status, `{"message":"${SENTINEL}"}`);
  const fail = async (err: unknown) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const op = vi.fn<() => Promise<string>>().mockRejectedValue(err);
    return (await attachWithRetry(op, { sleep: noSleep, maxAttempts: 2 }).catch((e) => e)) as AttachError;
  };

  it.each([
    [400, "attach_failed", "HubSpot could not attach the PDF"],
    [404, "attach_failed", "was not found in HubSpot"],
    [429, "attach_failed", "HubSpot is rate limiting"],
    [503, "attach_failed", "HubSpot could not attach the PDF"],
  ])("a %i answers fixed, classified text", async (status, code, text) => {
    const err = await fail(raw(status));
    expect(err).toBeInstanceOf(AttachError);
    expect(err.code).toBe(code);
    expect(err.message).toContain(text);
    expect(err.message).not.toContain(SENTINEL);
  });

  it("an auth failure answers the fixed reconnect text", async () => {
    const err = await fail(new HubSpotAuthError(SENTINEL));
    expect(err).toMatchObject({ code: "auth" });
    expect(err.message).toBe("HubSpot token expired. Re-authenticate and try again.");
  });

  it("a MISSING_SCOPES 403 answers the reconnect message that names only the scopes", async () => {
    const body = JSON.stringify({ category: "MISSING_SCOPES", message: SENTINEL, errors: [{ context: { requiredGranularScopes: ["files"] } }] });
    const err = await fail(new HubSpotApiError(`HubSpot API error 403: ${body}`, 403, body));
    expect(err).toMatchObject({ code: "auth" });
    expect(err.message).toContain("files");
    expect(err.message).not.toContain(SENTINEL);
  });

  it("logs the raw error server-side only", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const op = vi.fn<() => Promise<string>>().mockRejectedValue(raw(400));
    await attachWithRetry(op, { sleep: noSleep }).catch(() => {});
    expect(JSON.stringify(log.mock.calls)).toContain(SENTINEL);
    log.mockRestore();
  });
});
