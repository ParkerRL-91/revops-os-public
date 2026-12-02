import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CreditControlsPanel } from "./credit-controls-panel";

function reply(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, statusText: "", json: async () => body } as unknown as Response;
}

const BASE = {
  policy: { monthlyCap: 10000, creditPrice: null, priceCurrency: null },
  balance: { used: 1240, cap: 10000, remaining: 8760, balanceReported: 98760 },
  breakdown: {
    periodStart: "2026-11-01T00:00:00.000Z",
    periodEnd: "2026-12-01T00:00:00.000Z",
    total: 1240,
    lines: [
      { scopeType: "monitor", scopeId: "m-1", label: "Buyer moves", credits: 1200 },
      { scopeType: "reveal", scopeId: "reveals", label: "Contact reveals", credits: 37.5 },
      { scopeType: null, scopeId: null, label: "Earlier spend (before spend tracking by source)", credits: 2.5 },
    ],
  },
  budgets: [
    { id: "b-1", scopeType: "monitor", scopeId: "m-1", name: "Buyer moves", monthlyBudget: 1200, used: 1200, exhausted: true, resetsAt: "2026-12-01T00:00:00.000Z" },
    { id: "b-2", scopeType: "monitor", scopeId: "m-2", name: "New hires at target accounts", monthlyBudget: 0, used: 0, exhausted: true, resetsAt: "2026-12-01T00:00:00.000Z" },
  ],
  accuracy: [{ operation: "personMatch", settlements: 3, estimated: 120, actual: 96, ratio: 0.8 }],
};

function serve(credits: unknown = BASE, extra: (url: string, init?: RequestInit) => Response | undefined = () => undefined) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const hit = extra(url, init);
    if (hit) return hit;
    if (url === "/api/gtm/credits") return typeof credits === "function" ? (credits as () => Response)() : reply(credits);
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("the credit controls panel", () => {
  it("shows used, cap, what is left, and Apollo's own balance", async () => {
    serve();
    render(<CreditControlsPanel />);
    expect(await screen.findByText("Credit controls")).toBeInTheDocument();
    expect(screen.getAllByText("1,240").length).toBeGreaterThan(0);
    expect(screen.getByText("10,000")).toBeInTheDocument();
    expect(screen.getByText("8,760")).toBeInTheDocument();
    expect(screen.getByText(/Apollo's own balance: 98,760/)).toBeInTheDocument();
  });

  it("states the UTC month and the reset date", async () => {
    serve();
    render(<CreditControlsPanel />);
    expect(await screen.findByText(/runs 2026-11-01 to 2026-11-30 \(UTC calendar month\)/)).toBeInTheDocument();
    expect(screen.getByText(/reset on 2026-12-01/)).toBeInTheDocument();
  });

  it("warns that everything paid is blocked while no cap is set, and invents no remaining figure", async () => {
    serve({ ...BASE, policy: { ...BASE.policy, monthlyCap: null }, balance: { used: 0, cap: null, remaining: null, balanceReported: null } });
    render(<CreditControlsPanel />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/No monthly cap is set, so every paid action/);
    expect(screen.getByText("Not set")).toBeInTheDocument();
    expect(screen.getByText(/Apollo's own balance: not reported yet/)).toBeInTheDocument();
  });

  it("lists spend by source with fractions intact and a total", async () => {
    serve();
    render(<CreditControlsPanel />);
    expect(await screen.findByRole("button", { name: /Buyer moves/ })).toBeInTheDocument();
    expect(screen.getByText("37.5")).toBeInTheDocument();
    expect(screen.getByText("2.5")).toBeInTheDocument();
    expect(screen.getByText("Total this month")).toBeInTheDocument();
  });

  it("drills a line down to its ledger entries", async () => {
    const fetchMock = serve(BASE, (url) =>
      url.startsWith("/api/gtm/credits/entries")
        ? reply({ entries: [{ id: "l-1", createdAt: "2026-11-05T09:30:00.000Z", entryType: "settle", operation: "personMatch", estimated: 40, actual: 31, estimateVerified: false }] })
        : undefined
    );
    render(<CreditControlsPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /Buyer moves/ }));
    expect(await screen.findByText("2026-11-05 09:30")).toBeInTheDocument();
    expect(screen.getByText(/40 \(assumed rate\)/)).toBeInTheDocument();
    expect(fetchMock.mock.calls.some((c) => String(c[0]) === "/api/gtm/credits/entries?scopeType=monitor&scopeId=m-1")).toBe(true);
  });

  it("shows an exhausted budget as paused with its resume date", async () => {
    serve();
    render(<CreditControlsPanel />);
    expect((await screen.findAllByText("Paused: budget reached, resumes 2026-12-01")).length).toBe(2);
  });

  it("compares estimates with what Apollo charged", async () => {
    serve();
    render(<CreditControlsPanel />);
    expect(await screen.findByText("personMatch")).toBeInTheDocument();
    expect(screen.getByText("80%")).toBeInTheDocument();
  });

  it("shows an error with Retry, not '0 used', when the credit position fails to load", async () => {
    serve(() => reply({ error: "Failed to load the credit position" }, 500));
    render(<CreditControlsPanel />);
    expect(await screen.findByText("Could not load the credit position")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Retry/ })).toBeInTheDocument();
    expect(screen.queryByText("Used or reserved this month")).not.toBeInTheDocument();
  });

  it("saves the cap and price, then reloads", async () => {
    const fetchMock = serve(BASE, (url, init) => (url === "/api/gtm/credits/policy" && init?.method === "PUT" ? reply({ policy: {} }) : undefined));
    render(<CreditControlsPanel />);
    fireEvent.change(await screen.findByLabelText("Monthly cap (credits)"), { target: { value: "2500" } });
    fireEvent.change(screen.getByLabelText("Price per credit (optional)"), { target: { value: "0.05" } });
    fireEvent.click(screen.getByRole("button", { name: "Save cap" }));
    expect(await screen.findByText(/applies to this month immediately/)).toBeInTheDocument();
    const put = fetchMock.mock.calls.find((c) => String(c[0]) === "/api/gtm/credits/policy");
    expect(JSON.parse(String((put![1] as RequestInit).body))).toEqual({ monthlyCap: 2500, creditPrice: 0.05, priceCurrency: "USD" });
    await waitFor(() => expect(fetchMock.mock.calls.filter((c) => String(c[0]) === "/api/gtm/credits")).toHaveLength(2));
  });

  it("shows the server's refusal when a non-admin tries to change the cap", async () => {
    serve(BASE, (url) => (url === "/api/gtm/credits/policy" ? reply({ error: "Only an admin can change the credit cap" }, 403) : undefined));
    render(<CreditControlsPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Save cap" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Only an admin can change the credit cap");
  });

  it("shows spend in money only when a price per credit has been entered", async () => {
    serve({ ...BASE, policy: { monthlyCap: 10000, creditPrice: 0.05, priceCurrency: "USD" } });
    render(<CreditControlsPanel />);
    expect(await screen.findByText(/≈ \$62\.00 at the price you entered/)).toBeInTheDocument();
  });
});
