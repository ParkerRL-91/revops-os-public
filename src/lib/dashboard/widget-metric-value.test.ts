import { afterEach, describe, expect, it, vi } from "vitest";
import { loadWidgetMetricValue, resolveMetricValue } from "./widget-metric-value";

function stubFetch(impl: () => Promise<unknown>) {
  vi.stubGlobal("fetch", vi.fn(impl));
}
const json = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

afterEach(() => vi.unstubAllGlobals());

describe("loadWidgetMetricValue", () => {
  it("rejects when the request fails, instead of yielding 0", async () => {
    stubFetch(() => Promise.reject(new TypeError("network down")));
    await expect(loadWidgetMetricValue("arr")).rejects.toThrow("network down");
  });

  it("rejects on a 500 JSON body, even when it carries a metric-shaped payload", async () => {
    stubFetch(() => json(500, { error: "boom", metric: { value: 12 } }));
    await expect(loadWidgetMetricValue("arr")).rejects.toThrow("boom");
  });

  it("rejects a malformed 200 body", async () => {
    stubFetch(() => json(200, { metric: { value: "12" } }));
    await expect(loadWidgetMetricValue("arr")).rejects.toThrow(/numeric value/);
    stubFetch(() => json(200, {}));
    await expect(loadWidgetMetricValue("arr")).rejects.toThrow(/numeric value/);
  });

  it("keeps a genuine zero from a successful response", async () => {
    stubFetch(() => json(200, { metric: { value: 0 } }));
    await expect(loadWidgetMetricValue("arr")).resolves.toBe(0);
  });
});

describe("resolveMetricValue", () => {
  it("rejects null, NaN and missing metric", () => {
    expect(() => resolveMetricValue(null)).toThrow();
    expect(() => resolveMetricValue({ metric: { value: NaN } })).toThrow();
    expect(() => resolveMetricValue({ metric: {} })).toThrow();
    expect(resolveMetricValue({ metric: { value: 42.5 } })).toBe(42.5);
  });
});
