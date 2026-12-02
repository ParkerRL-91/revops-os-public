import { afterEach, describe, expect, it, vi } from "vitest";
import { HubSpotClient } from "./client";

// The client builds request URLs with `new URL()`, which resolves `..` segments, so an
// unencoded id could address a different HubSpot endpoint.
describe("HubSpotClient.getObject path encoding", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubFetch() {
    const fn = vi.fn().mockImplementation(
      async () => new Response(JSON.stringify({ id: "1", properties: {} }), { status: 200, headers: { "Content-Type": "application/json" } })
    );
    vi.stubGlobal("fetch", fn);
    return fn;
  }
  const urlOf = (fn: ReturnType<typeof vi.fn>) => new URL(fn.mock.calls[0][0] as string);

  it("keeps a numeric id unchanged", async () => {
    const f = stubFetch();
    await new HubSpotClient("t").getObject("deals", "8001", ["dealname"]);
    expect(urlOf(f).pathname).toBe("/crm/v3/objects/deals/8001");
    expect(urlOf(f).searchParams.get("properties")).toBe("dealname");
  });

  it("encodes an id so it stays one path segment", async () => {
    const f = stubFetch();
    await new HubSpotClient("t").getObject("deals", "123/../../owners?x=1");
    expect(urlOf(f).pathname).toBe("/crm/v3/objects/deals/123%2F..%2F..%2Fowners%3Fx%3D1");
    expect(urlOf(f).searchParams.get("x")).toBeNull();
  });
});
