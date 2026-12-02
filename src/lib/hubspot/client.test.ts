import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { HubSpotClient, HubSpotApiError, HubSpotAuthError } from "./client";

// Freeze timers so sleep() resolves immediately in tests
vi.useFakeTimers();

describe("HubSpotClient — 429 retry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("retries on 429 and succeeds on third attempt", async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { "Retry-After": "0" } })
      )
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { "Retry-After": "0" } })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ results: [], paging: undefined }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );

    vi.stubGlobal("fetch", mockFetch);
    // Run all pending timers (sleep calls) as promises resolve
    const runTimers = () => vi.runAllTimersAsync();

    const client = new HubSpotClient("test-token");
    const promise = client.getObjects("deals");
    await runTimers();
    const result = await promise;

    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(result).toEqual({ results: [], paging: undefined });
  });

  it("throws HubSpotApiError after 3 retries (4 total 429 responses)", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response("Rate limit exceeded", {
        status: 429,
        headers: { "Retry-After": "0" },
      })
    );

    vi.stubGlobal("fetch", mockFetch);
    const client = new HubSpotClient("test-token");
    // Attach .catch() BEFORE running timers so the rejection is handled immediately when it fires
    const caught = client.getObjects("deals").catch((e: unknown) => e);

    // Drain all timers for the 3 sleep() calls
    await vi.runAllTimersAsync();

    const error = await caught;
    expect(error).toBeInstanceOf(HubSpotApiError);
    expect((error as HubSpotApiError).status).toBe(429);
    expect(mockFetch).toHaveBeenCalledTimes(4); // 1 initial + 3 retries
  });

  it("throws HubSpotAuthError immediately on 401 without retrying", async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 401 }));

    vi.stubGlobal("fetch", mockFetch);
    const client = new HubSpotClient("bad-token");

    await expect(client.getObjects("deals")).rejects.toThrow(HubSpotAuthError);
    expect(mockFetch).toHaveBeenCalledTimes(1); // No retries on 401
  });

  it("throws HubSpotApiError immediately on 500 without retrying", async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValue(
        new Response("Internal Server Error", { status: 500 })
      );

    vi.stubGlobal("fetch", mockFetch);
    const client = new HubSpotClient("test-token");

    await expect(client.getObjects("deals")).rejects.toThrow(HubSpotApiError);
    expect(mockFetch).toHaveBeenCalledTimes(1); // No retries on 500
  });

  it("uses Retry-After header delay when provided", async () => {
    const sleepSpy = vi.spyOn(global, "setTimeout");

    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { "Retry-After": "5" } })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );

    vi.stubGlobal("fetch", mockFetch);
    const client = new HubSpotClient("test-token");
    const promise = client.getObjects("deals");
    await vi.runAllTimersAsync();
    await promise;

    // Retry-After: 5 → should sleep for 5000ms
    const sleepCall = sleepSpy.mock.calls.find(([, ms]) => ms === 5000);
    expect(sleepCall).toBeDefined();
  });
});

describe("HubSpotClient — quoting write methods", () => {
  function okFetch(body: unknown = { id: "1", results: [] }) {
    const fn = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })
    );
    vi.stubGlobal("fetch", fn);
    return fn;
  }
  function call(fn: ReturnType<typeof vi.fn>, i = 0) {
    const [url, init] = fn.mock.calls[i] as [string, RequestInit];
    return { url, method: init.method, body: init.body ? JSON.parse(init.body as string) : undefined };
  }
  const client = () => new HubSpotClient("test-token");

  it("batch creates, updates and archives line items", async () => {
    const f = okFetch();
    await client().batchCreateLineItems([{ name: "Seat", quantity: "2" }]);
    expect(call(f)).toMatchObject({
      url: "https://api.hubapi.com/crm/v3/objects/line_items/batch/create",
      method: "POST",
      body: { inputs: [{ properties: { name: "Seat", quantity: "2" } }] },
    });
    await client().batchUpdateLineItems([{ id: "9", properties: { price: "10" } }]);
    expect(call(f, 1)).toMatchObject({ url: expect.stringContaining("/line_items/batch/update"), body: { inputs: [{ id: "9" }] } });
    await client().batchArchiveLineItems(["9"]);
    expect(call(f, 2)).toMatchObject({ url: expect.stringContaining("/line_items/batch/archive"), body: { inputs: [{ id: "9" }] } });
  });

  it("skips the network for empty batches and refuses negative prices", async () => {
    const f = okFetch();
    expect(await client().batchCreateLineItems([])).toEqual([]);
    await client().batchArchiveLineItems([]);
    expect(f).not.toHaveBeenCalled();
    await expect(client().batchUpdateLineItems([{ id: "1", properties: { price: "-1" } }])).rejects.toBeInstanceOf(HubSpotApiError);
    expect(f).not.toHaveBeenCalled();
  });

  it("creates single line items, updates and deletes them", async () => {
    const f = okFetch();
    await client().createLineItem({ name: "x" });
    expect(call(f)).toMatchObject({ url: expect.stringContaining("/crm/v3/objects/line_items"), method: "POST" });
    await client().updateLineItem("5", { price: "3" });
    expect(call(f, 1)).toMatchObject({ url: expect.stringContaining("/line_items/5"), method: "PATCH" });
    f.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await client().deleteLineItem("5");
    expect(call(f, 2)).toMatchObject({ url: expect.stringContaining("/line_items/5"), method: "DELETE" });
  });

  it("creates, patches and deletes quotes and patches deals", async () => {
    const f = okFetch();
    await client().createQuote({ hs_title: "Q" });
    expect(call(f)).toMatchObject({ url: expect.stringContaining("/crm/v3/objects/quotes"), method: "POST", body: { properties: { hs_title: "Q" } } });
    await client().patchQuote("7", { hs_status: "DRAFT" });
    expect(call(f, 1)).toMatchObject({ url: expect.stringContaining("/quotes/7"), method: "PATCH" });
    await client().updateDeal("3", { amount: "10" });
    expect(call(f, 2)).toMatchObject({ url: expect.stringContaining("/deals/3"), method: "PATCH" });
    f.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await client().deleteQuote("7");
    expect(call(f, 3)).toMatchObject({ url: expect.stringContaining("/quotes/7"), method: "DELETE" });
  });

  it("writes v4 associations with a typeId and default", async () => {
    const f = okFetch();
    await client().associateWithTypeId("quotes", "1", "deals", "2", 64);
    expect(call(f)).toMatchObject({
      url: "https://api.hubapi.com/crm/v4/objects/quotes/1/associations/deals/2",
      method: "PUT",
      body: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 64 }],
    });
    await client().associateDefault("line_items", "1", "quotes", "2");
    expect(call(f, 1)).toMatchObject({ url: expect.stringContaining("/associations/default/quotes/2"), method: "PUT" });
  });

  it("creates a deal note with attachments", async () => {
    const f = okFetch();
    await client().createDealNote("3", "hello", ["f1", "f2"]);
    const { body } = call(f);
    expect(body.properties).toMatchObject({ hs_note_body: "hello", hs_attachment_ids: "f1;f2" });
    expect(body.associations[0]).toMatchObject({ to: { id: "3" }, types: [{ associationTypeId: 214 }] });
  });

  it("uploads a file as multipart without a JSON content type", async () => {
    const f = okFetch({ id: "file-1", url: "https://f/1" });
    const res = await client().uploadFile(Buffer.from("%PDF"), "q.pdf", "/quotes");
    expect(res).toEqual({ id: "file-1", url: "https://f/1" });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.hubapi.com/files/v3/files");
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.headers as Record<string, string>)["Content-Type"]).toBeUndefined();
  });

  it("lists every owner across pages", async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ id: "1", email: "a@x" }], paging: { next: { after: "n" } } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ id: "2" }] }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    const owners = await client().listAllOwners();
    expect(owners.map((o) => o.id)).toEqual(["1", "2"]);
    expect(String(f.mock.calls[1][0])).toContain("after=n");
  });

  it("keeps the HubSpot error body on a 403 so scope errors can be mapped", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('{"category":"MISSING_SCOPES"}', { status: 403 })));
    const err = await client().createQuote({}).catch((e) => e);
    expect(err).toBeInstanceOf(HubSpotApiError);
    expect(err.status).toBe(403);
    expect(err.body).toContain("MISSING_SCOPES");
  });
});
