import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import GtmPlaysPage from "./page";

function reply(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const play = (over: Record<string, unknown> = {}) => ({
  id: "play-1",
  name: "Mid-market SaaS lookalikes",
  description: "Companies resembling the four we closed this year",
  provider: "apollo",
  lawfulBasisNote: "Legitimate interest, Art 6(1)(f); notice sent on first contact",
  scheduleEnabled: false,
  lastRunAt: "2026-11-01T09:00:00.000Z",
  lastRunStatus: "awaiting_enrichment",
  createdAt: "2026-10-01T09:00:00.000Z",
  ...over,
});

function setup(plays: () => Response = () => reply({ plays: [play()] })) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/gtm/plays") return plays();
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the GTM plays page", () => {
  it("offers a way to build a play", async () => {
    setup();
    render(<GtmPlaysPage />);
    expect(await screen.findByRole("link", { name: "New play" })).toHaveAttribute("href", "/gtm/plays/new");
  });

  it("points an org with no plays at the builder, not at Settings", async () => {
    // "No plays yet → Go to Settings" is a dead end dressed up as help.
    setup(() => reply({ plays: [] }));
    render(<GtmPlaysPage />);
    expect(await screen.findByRole("link", { name: "Build your first play" })).toHaveAttribute(
      "href",
      "/gtm/plays/new"
    );
    expect(screen.queryByRole("button", { name: "Go to Settings" })).not.toBeInTheDocument();
  });

  it("lists a play with its description and last run", async () => {
    setup();
    render(<GtmPlaysPage />);
    expect(await screen.findByText("Mid-market SaaS lookalikes")).toBeInTheDocument();
    expect(screen.getByText(/Companies resembling the four/)).toBeInTheDocument();
    expect(screen.getByText(/last run 2026-11-01/)).toBeInTheDocument();
  });

  it("says a run is waiting on the reader rather than showing a raw status", async () => {
    setup();
    render(<GtmPlaysPage />);
    // "awaiting_enrichment" means nothing to a rep; "Waiting for you" is an instruction.
    expect(await screen.findByText("Waiting for you")).toBeInTheDocument();
  });

  it("shows the lawful basis on the card, not buried in a dialog", async () => {
    setup();
    render(<GtmPlaysPage />);
    expect(await screen.findByText(/Legitimate interest, Art 6\(1\)\(f\)/)).toBeInTheDocument();
  });

  it("does not link a play to a detail page that does not exist yet", async () => {
    setup();
    render(<GtmPlaysPage />);
    expect(await screen.findByText("Mid-market SaaS lookalikes")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Mid-market SaaS lookalikes" })).toBeNull();
  });

  it("says a play has never run rather than showing an empty date", async () => {
    setup(() => reply({ plays: [play({ lastRunAt: null, lastRunStatus: null })] }));
    render(<GtmPlaysPage />);
    expect(await screen.findByText(/never run/)).toBeInTheDocument();
  });

  it("explains where a first play comes from, rather than just saying there are none", async () => {
    setup(() => reply({ plays: [] }));
    render(<GtmPlaysPage />);
    expect(await screen.findByText("No plays yet")).toBeInTheDocument();
    expect(screen.getByText(/deals you have already won/)).toBeInTheDocument();
  });

  it("surfaces the server's own reason when the request fails", async () => {
    setup(() => reply({ error: "Failed to load plays" }, 500));
    render(<GtmPlaysPage />);
    expect(await screen.findByText("Failed to load plays")).toBeInTheDocument();
  });

  it("never renders a malformed response as an empty list", async () => {
    // "No plays yet" on a broken response reads as a working empty state, which is a lie.
    setup(() => reply({ unexpected: true }));
    render(<GtmPlaysPage />);
    await waitFor(() => expect(screen.getByText(/response was not understood/)).toBeInTheDocument());
    expect(screen.queryByText("No plays yet")).not.toBeInTheDocument();
  });

  it("reports a network failure rather than hanging on the loading state", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("network down");
    }));
    render(<GtmPlaysPage />);
    expect(await screen.findByText(/Could not reach the server/)).toBeInTheDocument();
  });
});
