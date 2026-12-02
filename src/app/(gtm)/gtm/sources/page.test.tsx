import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import GtmSourcesPage from "./page";

function reply(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const BODY = {
  sources: [
    { id: "s-1", provider: "apollo", displayName: "Apollo", status: "ok", statusReason: null, adapterVersion: "1", lastVerifiedAt: "2026-11-04T10:00:00.000Z" },
  ],
  balance: { used: 1240, cap: 10000, remaining: 8760, balanceReported: 98760 },
  assumedRates: [
    { key: "personMatch", endpoint: "/api/v1/people/bulk_match", min: 1, max: 1, note: "Assumed 1 credit per matched person; reconcile after the first real run." },
  ],
};

// The credit controls panel loads separately; its own behavior is tested in
// src/components/gtm/credit-controls-panel.test.tsx.
const CREDITS = {
  policy: { monthlyCap: 10000, creditPrice: null, priceCurrency: null },
  balance: { used: 1240, cap: 10000, remaining: 8760, balanceReported: 98760 },
  breakdown: { periodStart: "2026-11-01T00:00:00.000Z", periodEnd: "2026-12-01T00:00:00.000Z", total: 1240, lines: [] },
  budgets: [],
  accuracy: [],
};

function setup(body: () => Response = () => reply(BODY)) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === "/api/gtm/credits") return reply(CREDITS);
    if (String(input) === "/api/gtm/sources") return body();
    throw new Error(`unexpected fetch ${String(input)}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the sources and credits page", () => {
  it("names the cost rates that are our own reading rather than the provider's", async () => {
    setup();
    render(<GtmSourcesPage />);
    expect(await screen.findByText("1 cost rates are our own reading")).toBeInTheDocument();
    expect(screen.getByText("/api/v1/people/bulk_match")).toBeInTheDocument();
    expect(screen.getByText(/reconcile after the first real run/)).toBeInTheDocument();
  });

  it("says nothing about assumed rates when every rate is verified", async () => {
    setup(() => reply({ ...BODY, assumedRates: [] }));
    render(<GtmSourcesPage />);
    await screen.findByText("Credit controls");
    expect(screen.queryByText(/our own reading/)).not.toBeInTheDocument();
  });

  it("explains what a missing source actually prevents", async () => {
    setup(() => reply({ ...BODY, sources: [] }));
    render(<GtmSourcesPage />);
    expect(await screen.findByText("No source connected")).toBeInTheDocument();
    // The repo's EmptyState defaults to "Go to Settings"; Settings cannot connect Apollo.
    expect(screen.queryByRole("link", { name: "Go to Settings" })).toBeNull();
    expect(screen.getByText(/no run can discover anything/)).toBeInTheDocument();
  });

  it("says why a source is unusable rather than only that it is", async () => {
    setup(() => reply({
      ...BODY,
      sources: [{ ...BODY.sources[0], status: "invalid_key", statusReason: "Apollo rejected the API key." }],
    }));
    render(<GtmSourcesPage />);
    expect(await screen.findByText("Key rejected")).toBeInTheDocument();
    expect(screen.getByText("Apollo rejected the API key.")).toBeInTheDocument();
  });

  it("never renders a malformed response as a configured, zero-credit account", async () => {
    setup(() => reply({ unexpected: true }));
    render(<GtmSourcesPage />);
    await waitFor(() => expect(screen.getByText(/response was not understood/)).toBeInTheDocument());
    expect(screen.queryByText("Credits this month")).not.toBeInTheDocument();
  });

  it("surfaces the server's own reason when the request fails", async () => {
    setup(() => reply({ error: "Failed to load sources and credits" }, 500));
    render(<GtmSourcesPage />);
    expect(await screen.findByText("Failed to load sources and credits")).toBeInTheDocument();
  });

  describe("connecting Apollo", () => {
    const NONE = { ...BODY, sources: [] };
    function routes(post: () => Response, del: () => Response = () => reply({ removed: true })) {
      let connected = false;
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === "/api/gtm/credits") return reply(CREDITS);
        if (String(input) !== "/api/gtm/sources") throw new Error(`unexpected fetch ${String(input)}`);
        if (init?.method === "POST") {
          const r = post();
          connected = true;
          return r;
        }
        if (init?.method === "DELETE") {
          connected = false;
          return del();
        }
        return reply(connected ? BODY : NONE);
      });
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    }

    it("sends the key, clears the field, and keeps the result on screen after the reload", async () => {
      const fetchMock = routes(() => reply({ status: "ok", reason: null }));
      render(<GtmSourcesPage />);
      const field = await screen.findByLabelText("Apollo API key");
      fireEvent.change(field, { target: { value: "secret-key" } });
      fireEvent.click(screen.getByRole("button", { name: "Verify and connect" }));
      expect(await screen.findByText(/Apollo accepted the key/)).toBeInTheDocument();
      const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === "POST");
      expect(JSON.parse(String((post![1] as RequestInit).body))).toEqual({ apiKey: "secret-key" });
      await waitFor(() => expect(screen.getByLabelText("Replace the Apollo API key")).toHaveValue(""));
    });

    it("says plainly when Apollo rejects the key and nothing was stored", async () => {
      routes(() => reply({ status: "invalid_key", reason: "Apollo rejected the API key." }));
      render(<GtmSourcesPage />);
      fireEvent.change(await screen.findByLabelText("Apollo API key"), { target: { value: "wrong" } });
      fireEvent.click(screen.getByRole("button", { name: "Verify and connect" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(/rejected that key, so nothing was stored/);
    });

    it("shows the server's refusal for a non-admin", async () => {
      routes(() => reply({ error: "Only an admin can connect a data source" }, 403));
      render(<GtmSourcesPage />);
      fireEvent.change(await screen.findByLabelText("Apollo API key"), { target: { value: "k" } });
      fireEvent.click(screen.getByRole("button", { name: "Verify and connect" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Only an admin can connect a data source");
    });

    it("will not send an empty key", async () => {
      routes(() => reply({ status: "ok", reason: null }));
      render(<GtmSourcesPage />);
      await screen.findByLabelText("Apollo API key");
      expect(screen.getByRole("button", { name: "Verify and connect" })).toBeDisabled();
    });

    it("asks for confirmation before deleting the stored key", async () => {
      setup();
      const fetchMock = vi.mocked(globalThis.fetch);
      render(<GtmSourcesPage />);
      fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
      expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === "DELETE")).toBe(false);
      expect(screen.getByRole("button", { name: "Confirm: delete the key" })).toBeInTheDocument();
    });
  });
});
