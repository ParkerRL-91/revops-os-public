import { describe, expect, it, vi, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RunPlayButton } from "./run-play-button";

afterEach(() => vi.unstubAllGlobals());

describe("RunPlayButton", () => {
  it("is disabled with a link to Sources and credits when Apollo is not connected", () => {
    render(<RunPlayButton playId="p1" sourceReady={false} />);
    expect(screen.getByRole("button", { name: /Run this play/ })).toBeDisabled();
    expect(screen.getByRole("link", { name: /Connect Apollo on Sources and credits/ })).toHaveAttribute("href", "/gtm/sources");
  });

  it("shows the search-credit ceiling and spends nothing until the spend button is pressed", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ maxAccounts: 25, searchCreditCeiling: 1, cap: 25000, remaining: 24910 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<RunPlayButton playId="p1" sourceReady={true} />);
    fireEvent.click(screen.getByRole("button", { name: /Run this play/ }));
    fireEvent.click(screen.getByRole("button", { name: "Show the search cost" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Spend up to 1 credit and find accounts" })).toBeInTheDocument());
    expect(screen.getByText(/24,910 credits left this month of 25,000 credits/)).toBeInTheDocument();
    // Only the read-only price request has been made: no POST, so no run and no spend.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toEqual(["/api/gtm/plays/p1/runs?maxAccounts=25"]);
  });
});
