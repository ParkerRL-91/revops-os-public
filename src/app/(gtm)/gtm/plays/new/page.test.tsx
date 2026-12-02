/**
 * The play builder.
 *
 * Two things are worth testing here beyond "the form submits". The derive step must be visibly
 * free, because a screen that might spend money without saying so is the one thing a rep will
 * not click. And the evidence behind each filter must reach the screen: an audience that cannot
 * answer "why these?" is one nobody will send an email to.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const push = vi.fn();
// Stable across renders, as Next's router is. A fresh object per render re-creates every
// useCallback that depends on the router and hides stale-closure bugs.
const mockRouter = { push };
vi.mock("next/navigation", () => ({ useRouter: () => mockRouter }));

import NewPlayPage from "./page";

function reply(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const PROFILE = {
  seedCount: 3,
  companies: [
    { hubspotId: "co-1", name: "Umbrella" },
    { hubspotId: "co-2", name: "Hooli" },
    { hubspotId: "co-3", name: "Initrode" },
  ],
  company: { countries: ["United Kingdom"] },
  people: { titles: ["VP Sales"] },
  terms: [
    { field: "country", value: "United Kingdom", seeds: 3, stated: 3, share: 1 },
    { field: "industry", value: "Computer Software", seeds: 2, stated: 3, share: 2 / 3 },
  ],
  notes: ["No employeeRange was shared by enough seeds, so the audience is not filtered on it."],
};

const WON_DEALS = [
  { hubspotId: "12345", name: "Umbrella platform renewal", companyName: "Umbrella Ltd", amount: 120000, currency: "GBP", closeDate: "2026-06-30" },
  { hubspotId: "23456", name: "Hooli expansion", companyName: "Hooli", amount: 80000, currency: "GBP", closeDate: "2026-05-15" },
];

function setup(
  handlers: { derive?: () => Response; create?: () => Response } = {}
): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/gtm/plays/derive") return (handlers.derive ?? (() => reply(PROFILE)))();
    if (url === "/api/gtm/plays") return (handlers.create ?? (() => reply({ play: { id: "p-1" } }, 201)))();
    if (url === "/api/gtm/plays/won-deals") return reply({ deals: WON_DEALS });
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const typeSeeds = (value: string) =>
  fireEvent.change(screen.getByLabelText(/HubSpot deal IDs/), { target: { value } });

const clickDerive = () => fireEvent.click(screen.getByRole("button", { name: /Derive the profile/ }));

afterEach(() => {
  push.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the new play page", () => {
  it("says the derive step costs nothing, because that is the question a rep has", async () => {
    setup();
    render(<NewPlayPage />);
    expect(screen.getByText(/No credits are used/)).toBeInTheDocument();
  });

  it("will not derive from nothing", async () => {
    const fetchMock = setup();
    render(<NewPlayPage />);
    clickDerive();
    expect(await screen.findByRole("alert")).toHaveTextContent(/at least one won deal/);
    // The won-deal picker loads on mount; what must not happen is a derive call.
    expect(fetchMock.mock.calls.some((c) => String(c[0]) === "/api/gtm/plays/derive")).toBe(false);
  });

  it("accepts deal ids separated by commas or spaces", async () => {
    const fetchMock = setup();
    render(<NewPlayPage />);
    typeSeeds("12345, 23456 34567");
    clickDerive();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const derive = fetchMock.mock.calls.find((c) => String(c[0]) === "/api/gtm/plays/derive");
    const body = JSON.parse(String((derive![1] as RequestInit).body));
    expect(body.dealIds).toEqual(["12345", "23456", "34567"]);
  });

  it("shows the evidence for every filter, not just the filter", async () => {
    setup();
    render(<NewPlayPage />);
    typeSeeds("12345");
    clickDerive();
    // "why these?" is the first question anyone asks of a generated audience.
    expect(await screen.findByText("3 of 3 (100%)")).toBeInTheDocument();
    expect(screen.getByText("2 of 3 (67%)")).toBeInTheDocument();
  });

  it("shows the deriver's caveats rather than presenting a thin profile as a finding", async () => {
    setup();
    render(<NewPlayPage />);
    typeSeeds("12345");
    clickDerive();
    expect(await screen.findByText(/No employeeRange was shared by enough seeds/)).toBeInTheDocument();
  });

  it("says so when the seeds agreed on nothing at all", async () => {
    setup({ derive: () => reply({ ...PROFILE, terms: [] }) });
    render(<NewPlayPage />);
    typeSeeds("12345");
    clickDerive();
    expect(await screen.findByText(/Nothing was shared by enough of these deals/)).toBeInTheDocument();
  });

  it("surfaces the server's own reason when deriving fails", async () => {
    setup({ derive: () => reply({ error: "A profile is derived from at most 50 seed deals." }, 400) });
    render(<NewPlayPage />);
    typeSeeds("12345");
    clickDerive();
    expect(await screen.findByRole("alert")).toHaveTextContent(/at most 50 seed deals/);
  });

  it("will not save a play without a name", async () => {
    setup();
    render(<NewPlayPage />);
    typeSeeds("12345");
    clickDerive();
    expect(await screen.findByRole("button", { name: "Save play" })).toBeDisabled();
  });

  it("defaults suppression to customers and open deals, not to nothing", async () => {
    setup();
    render(<NewPlayPage />);
    typeSeeds("12345");
    clickDerive();
    expect(await screen.findByLabelText("Existing customers")).toBeChecked();
    expect(screen.getByLabelText("Accounts with an open deal")).toBeChecked();
    // The strict setting hides most of a mature portal, so it is opt-in.
    expect(screen.getByLabelText("Anything already in HubSpot")).not.toBeChecked();
  });

  it("says what a run would be charged for, before anyone saves", async () => {
    setup();
    render(<NewPlayPage />);
    typeSeeds("12345");
    clickDerive();
    expect(await screen.findByText(/Billable per accepted account: Company detail, Up to 2 people, Work email\./))
      .toBeInTheDocument();
  });

  it("says plainly when a play spends nothing at all", async () => {
    setup();
    render(<NewPlayPage />);
    typeSeeds("12345");
    clickDerive();
    fireEvent.click(await screen.findByLabelText("Full company detail"));
    fireEvent.change(screen.getByLabelText("People per account"), { target: { value: "0" } });
    expect(screen.getByText(/produces an account list and spends no credits/)).toBeInTheDocument();
  });

  it("cannot be asked to reveal contact details for nobody", async () => {
    setup();
    render(<NewPlayPage />);
    typeSeeds("12345");
    clickDerive();
    fireEvent.change(await screen.findByLabelText("People per account"), { target: { value: "0" } });
    expect(screen.getByLabelText("Reveal work email")).toBeDisabled();
    expect(screen.getByLabelText("Reveal work email")).not.toBeChecked();
    expect(screen.getByLabelText("Reveal direct dial")).toBeDisabled();
  });

  it("will not let the account ceiling be removed by typing past it", async () => {
    // Discovery is billed per page, so an audience with no ceiling is an open invoice.
    setup();
    render(<NewPlayPage />);
    typeSeeds("12345");
    clickDerive();
    const ceiling = await screen.findByLabelText(/Most accounts per run/);
    fireEvent.change(ceiling, { target: { value: "999999" } });
    expect(ceiling).toHaveValue(2000);
    fireEvent.change(ceiling, { target: { value: "0" } });
    expect(ceiling).toHaveValue(1);
  });

  it("saves the suppression, enrichment and output the reader chose", async () => {
    const fetchMock = setup();
    render(<NewPlayPage />);
    typeSeeds("12345");
    clickDerive();
    fireEvent.click(await screen.findByLabelText("Anything already in HubSpot"));
    fireEvent.change(screen.getByLabelText(/Suppress after a loss/), { target: { value: "180" } });
    fireEvent.change(screen.getByLabelText("An uncertain match"), { target: { value: "suppress" } });
    fireEvent.click(screen.getByLabelText("Reveal direct dial"));
    fireEvent.change(screen.getByLabelText(/Most accounts per run/), { target: { value: "50" } });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Mid-market SaaS lookalikes" } });
    fireEvent.click(screen.getByRole("button", { name: "Save play" }));

    await waitFor(() => expect(push).toHaveBeenCalled());
    const create = fetchMock.mock.calls.find((c) => String(c[0]) === "/api/gtm/plays");
    const { config } = JSON.parse(String((create![1] as RequestInit).body));
    expect(config.suppression).toMatchObject({
      suppressCustomers: true,
      suppressAnyExistingCompany: true,
      suppressRecentLossDays: 180,
      ambiguousMatchPolicy: "suppress",
    });
    expect(config.enrichment).toMatchObject({ peoplePerAccount: 2, revealEmails: true, revealPhones: true });
    expect(config.output).toEqual({ maxAccounts: 50 });
  });

  it("lets a reader pick seed deals by company instead of typing deal ids", async () => {
    const fetchMock = setup();
    render(<NewPlayPage />);
    fireEvent.click(await screen.findByLabelText(/Umbrella Ltd/));
    fireEvent.click(screen.getByLabelText(/Hooli/));
    expect(screen.getByLabelText(/HubSpot deal IDs/)).toHaveValue("12345, 23456");
    clickDerive();
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]) === "/api/gtm/plays/derive")).toBe(true));
    const derive = fetchMock.mock.calls.find((c) => String(c[0]) === "/api/gtm/plays/derive");
    expect(JSON.parse(String((derive![1] as RequestInit).body)).dealIds).toEqual(["12345", "23456"]);
  });

  it("unticks a picked deal and narrows the list by search", async () => {
    setup();
    render(<NewPlayPage />);
    const umbrella = await screen.findByLabelText(/Umbrella Ltd/);
    fireEvent.click(umbrella);
    fireEvent.click(umbrella);
    expect(screen.getByLabelText(/HubSpot deal IDs/)).toHaveValue("");
    fireEvent.change(screen.getByLabelText("Search won deals"), { target: { value: "hooli" } });
    expect(screen.queryByLabelText(/Umbrella Ltd/)).toBeNull();
    expect(screen.getByLabelText(/Hooli/)).toBeInTheDocument();
  });

  it("still allows pasting ids when the won-deal list fails to load", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/gtm/plays/won-deals") return reply({ error: "boom" }, 500);
      return reply(PROFILE);
    }));
    render(<NewPlayPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/paste deal IDs/);
    expect(screen.getByLabelText(/HubSpot deal IDs/)).toBeEnabled();
  });

  it("saves the job titles typed by hand, since personas cannot be derived here yet", async () => {
    const fetchMock = setup();
    render(<NewPlayPage />);
    typeSeeds("12345");
    clickDerive();
    fireEvent.change(await screen.findByLabelText("Job titles to target"), {
      target: { value: "Sales Director, Account Executive, Sales Director" },
    });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Mid-market SaaS lookalikes" } });
    fireEvent.click(screen.getByRole("button", { name: "Save play" }));

    await waitFor(() => expect(push).toHaveBeenCalled());
    const create = fetchMock.mock.calls.find((c) => String(c[0]) === "/api/gtm/plays");
    const { config } = JSON.parse(String((create![1] as RequestInit).body));
    expect(config.people.titles).toEqual(["Sales Director", "Account Executive"]);
  });

  it("saves titles typed last, just before saving (no stale callback)", async () => {
    const fetchMock = setup();
    render(<NewPlayPage />);
    typeSeeds("12345");
    clickDerive();
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Mid-market SaaS lookalikes" } });
    fireEvent.change(screen.getByLabelText("Job titles to target"), { target: { value: "Sales Director" } });
    fireEvent.click(screen.getByRole("button", { name: "Save play" }));

    await waitFor(() => expect(push).toHaveBeenCalled());
    const create = fetchMock.mock.calls.find((c) => String(c[0]) === "/api/gtm/plays");
    const { config } = JSON.parse(String((create![1] as RequestInit).body));
    expect(config.people.titles).toEqual(["Sales Director"]);
  });

  it("freezes the evidence into the saved play, so it can still explain itself later", async () => {
    const fetchMock = setup();
    render(<NewPlayPage />);
    typeSeeds("12345");
    clickDerive();
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Mid-market SaaS lookalikes" } });
    fireEvent.change(screen.getByLabelText(/Lawful basis/), {
      target: { value: "Legitimate interest, Art 6(1)(f)" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save play" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/gtm/plays"));
    const create = fetchMock.mock.calls.find((c) => String(c[0]) === "/api/gtm/plays");
    const body = JSON.parse(String((create![1] as RequestInit).body));
    expect(body.name).toBe("Mid-market SaaS lookalikes");
    expect(body.lawfulBasisNote).toBe("Legitimate interest, Art 6(1)(f)");
    expect(body.config.origin).toBe("lookalike");
    expect(body.config.seedDealIds).toEqual(["12345"]);
    expect(body.config.seedCompanyIds).toEqual(["co-1", "co-2", "co-3"]);
    // The seeds can change in HubSpot; the play's account of itself must not change with them.
    expect(body.config.terms).toEqual(PROFILE.terms);
  });

  it("keeps the reader on the page and says why when saving fails", async () => {
    setup({ create: () => reply({ error: "Only an admin or manager can create a play" }, 403) });
    render(<NewPlayPage />);
    typeSeeds("12345");
    clickDerive();
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Nope" } });
    fireEvent.click(screen.getByRole("button", { name: "Save play" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/admin or manager/);
    expect(push).not.toHaveBeenCalled();
  });

  it("reports a dead server without claiming the play was saved", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    render(<NewPlayPage />);
    typeSeeds("12345");
    clickDerive();
    // The picker reports its own failed load too; the derive error must be among the alerts.
    await waitFor(async () => {
      const alerts = await screen.findAllByRole("alert");
      expect(alerts.some((a) => /Could not reach the server/.test(a.textContent ?? ""))).toBe(true);
    });
  });
});
