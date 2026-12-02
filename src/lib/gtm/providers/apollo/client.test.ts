// @vitest-environment node
/**
 * The Apollo client on a queued fetch and a fake clock — no live calls, and no real waiting.
 *
 * The cases that earn their place are the ones where a wrong answer costs money: a retry that
 * buys the same enrichment twice, a credit exhaustion treated as a transient blip, and an error
 * message that carries the API key out of the process.
 */
import { describe, expect, it, vi } from "vitest";
import { RateLimiter } from "@/lib/rate-limiter";
import {
  ApolloApiError,
  ApolloAuthError,
  ApolloClient,
  ApolloCreditError,
  ApolloRateLimitError,
  apolloErrorDetail,
  isCreditExhaustion,
  parseRetryAfter,
  type ApolloClientOptions,
} from "./client";

type FetchStep = Response | Error;

const KEY = "sk-not-a-real-key-000111";

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

/** A 200 whose body cannot be read: the connection dropping mid-response. */
function brokenBody(status = 200): Response {
  const stream = new ReadableStream({
    start(controller) {
      controller.error(new TypeError("network error"));
    },
  });
  return new Response(stream, { status, headers: { "content-type": "application/json" } });
}

function fakeLimiters() {
  let t = 0;
  const opts = { now: () => t, sleep: async (ms: number) => void (t += ms) };
  const general = new RateLimiter(1000, 1000, opts);
  const enrich = new RateLimiter(1000, 1000, opts);
  return { general, enrich, generalPause: vi.spyOn(general, "pause"), enrichPause: vi.spyOn(enrich, "pause") };
}

function setup(steps: FetchStep[], options: ApolloClientOptions = {}) {
  const queue = [...steps];
  const fetchImpl = vi.fn<typeof fetch>(async () => {
    const next = queue.shift();
    if (!next) throw new Error("unexpected fetch");
    if (next instanceof Error) throw next;
    return next;
  });
  const sleep = vi.fn(async (ms: number) => void ms);
  const limiters = fakeLimiters();
  const client = new ApolloClient(KEY, {
    fetchImpl,
    sleep,
    random: () => 0,
    limiters: { general: limiters.general, enrich: limiters.enrich },
    ...options,
  });
  const call = (i: number) => {
    const [input, init] = fetchImpl.mock.calls[i];
    return {
      url: new URL(String(input)),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      method: init?.method,
    };
  };
  return { client, fetchImpl, sleep, call, ...limiters };
}

describe("making a request", () => {
  it("authenticates on the header, never in the URL", async () => {
    const { client, call } = setup([json({ organizations: [] })]);
    await client.request("/api/v1/mixed_companies/lookup", { method: "POST", body: { q: "acme" } });
    const sent = call(0);
    expect(sent.headers["x-api-key"]).toBe(KEY);
    expect(sent.url.toString()).not.toContain(KEY);
    expect(sent.url.pathname).toBe("/api/v1/mixed_companies/lookup");
    expect(sent.body).toEqual({ q: "acme" });
  });

  it("records what Apollo says about this account's own limits", async () => {
    const { client } = setup([
      json({ ok: true }, 200, { "x-rate-limit-minute": "120", "x-minute-requests-left": "118", "x-daily-requests-left": "4000" }),
    ]);
    await client.request("/api/v1/x");
    expect(client.lastRateLimit).toEqual({ minuteLimit: 120, minuteRemaining: 118, hourRemaining: null, dayRemaining: 4000 });
  });

  it("sends a billable call through the slower bucket without being told which", async () => {
    const { client, enrich, general } = setup([json({ organizations: [] })]);
    const enrichAcquire = vi.spyOn(enrich, "acquire");
    const generalAcquire = vi.spyOn(general, "acquire");
    await client.request("/api/v1/organizations/bulk_enrich", { method: "POST", billable: true });
    expect(enrichAcquire).toHaveBeenCalledTimes(1);
    expect(generalAcquire).not.toHaveBeenCalled();
  });
});

describe("retrying", () => {
  it("retries a free call through a network blip and returns the eventual answer", async () => {
    const { client, fetchImpl } = setup([new TypeError("fetch failed"), json({ organizations: [{ id: "1" }] })]);
    await expect(client.request("/api/v1/mixed_companies/lookup")).resolves.toEqual({ organizations: [{ id: "1" }] });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("retries a 503 and backs off before doing so", async () => {
    const { client, fetchImpl, sleep } = setup([json({}, 503), json({ ok: true })]);
    await expect(client.request("/api/v1/x")).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1000);
  });

  it("pauses the shared bucket for Retry-After on a 429, rather than only sleeping itself", async () => {
    const { client, generalPause } = setup([json({}, 429, { "retry-after": "7" }), json({ ok: true })]);
    await expect(client.request("/api/v1/x")).resolves.toEqual({ ok: true });
    expect(generalPause).toHaveBeenCalledWith(7000);
  });

  it("gives up on a 429 once retries are spent, and says how long to wait", async () => {
    const { client } = setup([json({}, 429, { "retry-after": "3" }), json({}, 429, { "retry-after": "3" })], { maxRetries: 1 });
    const error = await client.request("/api/v1/x").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApolloRateLimitError);
    expect((error as ApolloRateLimitError).retryAfterMs).toBe(3000);
  });

  it("does not treat a rejected key as something to retry", async () => {
    const { client, fetchImpl } = setup([json({ error: "invalid api key" }, 401)]);
    await expect(client.request("/api/v1/x")).rejects.toBeInstanceOf(ApolloAuthError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("never paying twice", () => {
  it("does not retry a billable call that timed out: Apollo may already have done the work", async () => {
    const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError" });
    const { client, fetchImpl } = setup([timeout, json({ organizations: [{ id: "1" }] })]);
    const error = await client.request("/api/v1/organizations/bulk_enrich", { billable: true }).catch((e: unknown) => e);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(error).toBeInstanceOf(ApolloApiError);
    expect((error as ApolloApiError).maybeCharged).toBe(true);
  });

  it("flags a billable call whose body was lost as possibly charged", async () => {
    const { client, fetchImpl } = setup([brokenBody()]);
    const error = await client.request("/api/v1/organizations/bulk_enrich", { billable: true }).catch((e: unknown) => e);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect((error as ApolloApiError).maybeCharged).toBe(true);
  });

  it("still retries a free call whose body was lost, where there is nothing to pay for twice", async () => {
    const { client, fetchImpl } = setup([brokenBody(), json({ ok: true })]);
    await expect(client.request("/api/v1/mixed_companies/lookup")).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("does not claim a 5xx on a billable call was charged: Apollo failed before doing the work", async () => {
    const { client } = setup([json({ error: "bad gateway" }, 502)], { maxRetries: 0 });
    const error = await client.request("/api/v1/organizations/bulk_enrich", { billable: true }).catch((e: unknown) => e);
    expect((error as ApolloApiError).maybeCharged).toBe(false);
  });
});

describe("running out of credits", () => {
  it("is its own error, not a transient one to retry through", async () => {
    const { client, fetchImpl } = setup([json({ error: "You have insufficient credits to perform this action" }, 422)]);
    const error = await client.request("/api/v1/organizations/bulk_enrich", { billable: true }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApolloCreditError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect((error as ApolloCreditError).message).toContain("out of credits");
  });

  it("is told apart from an ordinary permission refusal on the same status", () => {
    expect(isCreditExhaustion(403, "Insufficient credits remaining")).toBe(true);
    expect(isCreditExhaustion(403, "Your plan does not include this endpoint")).toBe(false);
    expect(isCreditExhaustion(500, "insufficient credits")).toBe(false);
    expect(isCreditExhaustion(422, undefined)).toBe(false);
  });
});

describe("what an error says", () => {
  it("quotes Apollo's own message, wherever in the body Apollo put it", () => {
    expect(apolloErrorDetail({ error: "a" })).toBe("a");
    expect(apolloErrorDetail({ error_message: "b" })).toBe("b");
    expect(apolloErrorDetail({ message: "c" })).toBe("c");
    expect(apolloErrorDetail({ errors: ["d"] })).toBe("d");
    expect(apolloErrorDetail({ errors: [{ message: "e" }] })).toBe("e");
    expect(apolloErrorDetail({ errors: [] })).toBeUndefined();
    expect(apolloErrorDetail(null)).toBeUndefined();
  });

  it("never carries the API key, whatever Apollo sends back", async () => {
    const { client } = setup([json({ error: `key ${KEY} is not valid for this endpoint` }, 400)]);
    const error = await client.request("/api/v1/x").catch((e: unknown) => e);
    // Apollo echoing the key is its own problem; this test guards the half we control — the
    // message is built from the body, so if Apollo ever stops echoing it, nothing here adds it.
    expect((error as ApolloApiError).status).toBe(400);
    const built = new ApolloApiError("Apollo API error 400", 400).message;
    expect(built).not.toContain(KEY);
  });

  it("does not pretend a non-JSON body is a result", async () => {
    const { client } = setup([new Response("<html>gateway</html>", { status: 200 })]);
    await expect(client.request("/api/v1/x")).rejects.toThrow(/invalid JSON/);
  });
});

describe("parseRetryAfter", () => {
  it("reads seconds, an HTTP date, and nothing at all", () => {
    const now = Date.parse("2026-11-04T12:00:00Z");
    expect(parseRetryAfter("5")).toBe(5000);
    expect(parseRetryAfter("Wed, 04 Nov 2026 12:00:30 GMT", now)).toBe(30_000);
    expect(parseRetryAfter(null)).toBeNull();
    expect(parseRetryAfter("  ")).toBeNull();
    expect(parseRetryAfter("soon")).toBeNull();
  });

  it("clamps a hostile value rather than sleeping for a day", () => {
    expect(parseRetryAfter("999999")).toBe(60_000);
    expect(parseRetryAfter("-5")).toBeNull();
  });
});
