import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import GtmRunPage from "./page";

function reply(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const account = (over: Record<string, unknown> = {}) => ({
  id: "ra-1",
  accountId: "acc-1",
  decision: "included",
  suppressionReason: null,
  suppressionEvidence: {},
  humanDecision: null,
  enrichedAt: null,
  name: "Initrode Ltd",
  domain: "initrode.co.uk",
  country: "United Kingdom",
  industry: "Computer Software",
  employeeCount: 15000,
  matchStatus: "no_match",
  hubspotCompanyId: null,
  ...over,
});

const RUN = {
  id: "run-1",
  status: "awaiting_enrichment",
  counts: {
    discovered: 100,
    included: 3,
    suppressed: 95,
    review: 2,
    byReason: { customer: 60, open_deal: 30, recently_surfaced: 5, ambiguous_match: 2 },
  },
  dataSyncedAt: "2026-11-04T06:00:00.000Z",
  estimatedCredits: null,
  confirmedCredits: null,
  actualCredits: null,
};

function setup(
  run: () => Response = () => reply({ run: RUN, accounts: [account()] }),
  confirm: () => Response = () => reply({ accepted: 1, reserved: 1, status: "enriching" })
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/gtm/runs/run-1") return run();
    if (url === "/api/gtm/runs/run-1/confirm" && init?.method === "POST") return confirm();
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

vi.mock("next/navigation", () => ({ useParams: () => ({ runId: "run-1" }) }));

const renderRun = () => render(<GtmRunPage />);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the run workspace", () => {
  describe("the suppression panel", () => {
    it("says why the removed accounts were removed, broken down by reason", async () => {
      // Seeing 95 vanish WITH reasons is persuasive. Seeing 3 survive with no explanation is
      // indistinguishable from a broken query, which is the whole argument for this panel.
      setup();
      renderRun();
      expect(await screen.findByText("Why 95 were removed")).toBeInTheDocument();
      expect(screen.getByText("Already a customer")).toBeInTheDocument();
      expect(screen.getByText("60")).toBeInTheDocument();
      expect(screen.getByText("Has an open deal")).toBeInTheDocument();
    });

    it("lists the reasons in a fixed order, so one run reads like the next", async () => {
      setup();
      renderRun();
      await screen.findByText("Already a customer");
      const shown = screen.getAllByText(/Already a customer|Has an open deal|Surfaced by a recent run/);
      expect(shown.map((n) => n.textContent)).toEqual([
        "Already a customer",
        "Has an open deal",
        "Surfaced by a recent run",
      ]);
    });

    it("says so plainly when nothing was removed", async () => {
      setup(() => reply({ run: { ...RUN, counts: { discovered: 3, included: 3, suppressed: 0, review: 0, byReason: {} } }, accounts: [account()] }));
      renderRun();
      expect(await screen.findByText(/Every account found is new to you/)).toBeInTheDocument();
    });
  });

  it("shows how stale the mirror was when suppression ran", async () => {
    // A run matched against a day-old mirror suppressed on a day-old answer.
    setup();
    renderRun();
    expect(await screen.findByText(/Matched against HubSpot data from 2026-11-04 06:00/)).toBeInTheDocument();
  });

  it("separates the accounts that need a human from the ones that do not", async () => {
    setup(() => reply({
      run: RUN,
      accounts: [account(), account({ id: "ra-2", accountId: "acc-2", decision: "review", suppressionReason: "ambiguous_match", name: "Ambiguous Corp" })],
    }));
    renderRun();
    // The heading counts the rows listed, not the run's tally, so it cannot overstate the list.
    expect(await screen.findByText("1 needs a human")).toBeInTheDocument();
    expect(screen.getByText("Ambiguous Corp")).toBeInTheDocument();
    // The reason shows twice on purpose: once as a line in the breakdown, once on the row it
    // explains. A reader should be able to get from the tally to the account it refers to.
    expect(screen.getAllByText("Matches more than one HubSpot company")).toHaveLength(2);
  });

  describe("choosing what to enrich", () => {
    it("starts with nothing selected, so nothing is spent by default", async () => {
      setup();
      renderRun();
      expect(await screen.findByText("0 selected")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Finish without enriching/ })).toBeInTheDocument();
    });

    it("selects a row and says what enriching it would cover", async () => {
      setup();
      renderRun();
      fireEvent.click(await screen.findByLabelText(/Enrich Initrode/));
      expect(screen.getByText("1 selected")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Enrich 1" })).toBeInTheDocument();
    });

    it("shows the credit cost before enriching is allowed, and none when nothing is ticked", async () => {
      setup();
      renderRun();
      await screen.findByLabelText(/Enrich Initrode/);
      expect(screen.queryByTestId("credit-estimate")).not.toBeInTheDocument();
      fireEvent.click(screen.getByLabelText(/Enrich Initrode/));
      expect(screen.getByTestId("credit-estimate")).toHaveTextContent(/Costs up to 1 credit\b(?!s)/);
      expect(screen.getByTestId("credit-estimate")).toHaveTextContent(/Rate confirmed by Apollo/);
    });

    it("sends only the accounts that were ticked", async () => {
      const fetchMock = setup();
      renderRun();
      fireEvent.click(await screen.findByLabelText(/Enrich Initrode/));
      fireEvent.click(screen.getByRole("button", { name: "Enrich 1" }));
      await waitFor(() => {
        const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith("/confirm"));
        expect(JSON.parse(String(call?.[1]?.body))).toEqual({ acceptedAccountIds: ["acc-1"] });
      });
    });

    it("surfaces a refusal by the cap instead of looking like it worked", async () => {
      setup(undefined, () => reply({ error: "Run needs 40 credits and the period has 10 left. Nothing was spent." }, 402));
      renderRun();
      fireEvent.click(await screen.findByLabelText(/Enrich Initrode/));
      fireEvent.click(screen.getByRole("button", { name: "Enrich 1" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(/Nothing was spent/);
    });

    it("offers no way to spend once the run is past the gate", async () => {
      setup(() => reply({ run: { ...RUN, status: "ready_for_review" }, accounts: [account()] }));
      renderRun();
      await screen.findByText("Initrode Ltd");
      expect(screen.queryByRole("button", { name: /Enrich/ })).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/Enrich Initrode/)).not.toBeInTheDocument();
    });
  });

  it("treats an audience you already cover as a useful answer, not a failure", async () => {
    setup(() => reply({ run: { ...RUN, counts: { ...RUN.counts, included: 0 } }, accounts: [] }));
    renderRun();
    expect(await screen.findByText("Nothing new here")).toBeInTheDocument();
    expect(screen.getByText(/the audience is already covered/)).toBeInTheDocument();
  });

  it("says a failed run cost nothing, because that is the first question", async () => {
    setup(() => reply({ run: { ...RUN, status: "failed" }, accounts: [] }));
    renderRun();
    expect(await screen.findByText(/This run failed. Nothing was spent on it./)).toBeInTheDocument();
  });

  it("surfaces the server's own reason when the run cannot be loaded", async () => {
    setup(() => reply({ error: "No such run" }, 404));
    renderRun();
    expect(await screen.findByText("No such run")).toBeInTheDocument();
  });

  it("never renders a malformed response as an empty run", async () => {
    setup(() => reply({ unexpected: true }));
    renderRun();
    await waitFor(() => expect(screen.getByText(/response was not understood/)).toBeInTheDocument());
    expect(screen.queryByText(/were removed/)).not.toBeInTheDocument();
  });
});
