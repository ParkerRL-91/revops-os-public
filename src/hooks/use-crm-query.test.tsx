import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useCrmQuery, useRecipeRun } from "./use-crm-query";

function stubFetch(res: { ok: boolean; status: number; body: string }) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(res.body, { status: res.status, headers: { "Content-Type": "application/json" } })),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe.each([
  ["useCrmQuery", () => useCrmQuery("deals")],
  ["useRecipeRun", () => useRecipeRun("r1")],
])("%s error contract", (_name, useHook) => {
  it("exposes an error, not empty data, for a 500 whose body has no error field", async () => {
    stubFetch({ ok: false, status: 500, body: "{}" });
    const { result } = renderHook(useHook);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBeTruthy();
    expect(result.current.data).toEqual([]);
  });

  it("exposes an error for a 200 whose body is not JSON", async () => {
    stubFetch({ ok: true, status: 200, body: "<html>" });
    const { result } = renderHook(useHook);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBeTruthy();
  });

  it("returns rows and no error on success", async () => {
    stubFetch({ ok: true, status: 200, body: JSON.stringify({ data: [{ a: 1 }] }) });
    const { result } = renderHook(useHook);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBeNull();
    expect(result.current.data).toEqual([{ a: 1 }]);
  });
});
