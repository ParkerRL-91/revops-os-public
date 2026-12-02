import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { useQuotingGate } from "./quoting-tab";

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useQuotingGate", () => {
  it("reports error on a failed capabilities check, then Retry refetches and success clears the error", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(500, { error: "boom" }))
      .mockResolvedValueOnce(json(200, { quotingEnabled: true, pricingEnabled: false }));
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useQuotingGate());
    await waitFor(() => expect(result.current.gate.status).toBe("error"));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    act(() => result.current.retry());
    expect(result.current.gate.status).toBe("loading");
    await waitFor(() => expect(result.current.gate).toEqual({ status: "on", pricingEnabled: false }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("treats a network failure as error and a 404 as off", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const failed = renderHook(() => useQuotingGate());
    await waitFor(() => expect(failed.result.current.gate.status).toBe("error"));

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(404, { error: "Not found" })));
    const off = renderHook(() => useQuotingGate());
    await waitFor(() => expect(off.result.current.gate.status).toBe("off"));
  });
});

describe("settings page Quoting error branch", () => {
  it("renders the failure message and a Retry control wired to the hook's retry for every Quoting key", () => {
    const src = readFileSync(path.resolve(__dirname, "../../../app/(dashboard)/settings/page.tsx"), "utf8");
    expect(src).toMatch(/const \{ gate: quotingGate, retry: retryQuotingGate \} = useQuotingGate\(\)/);
    const branch = src.slice(src.indexOf("QUOTING_PAGE_KEYS.map"));
    const errorBranch = branch.slice(branch.indexOf('quotingGate.status === "error"'), branch.indexOf("quotingPages.some"));
    expect(errorBranch).toContain("Quoting settings could not be loaded");
    expect(errorBranch).toMatch(/onClick=\{retryQuotingGate\}[\s\S]*Retry/);
  });
});
