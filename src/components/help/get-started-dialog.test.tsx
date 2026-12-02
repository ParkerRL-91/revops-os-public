import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { GetStartedDialog } from "./get-started-dialog";
import { HelpGuideModal } from "./help-guide-modal";
import { HelpIndex } from "./help-index";
import { GET_STARTED_STEPS, useGetStartedStore } from "@/lib/help/get-started";
import { getGuide } from "@/lib/help";

vi.mock("next/navigation", () => ({ usePathname: () => "/help" }));

const fetchMock = vi.fn();

function serve(state: Record<string, unknown>, postOk = true) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (init?.method === "POST") return Promise.resolve({ ok: postOk, json: async () => ({}) });
    return Promise.resolve({ ok: true, json: async () => ({ state }) });
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  sessionStorage.clear();
  useGetStartedStore.setState({ open: false });
});
afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

describe("the get started window", () => {
  it("opens for a user who has not dismissed it, as a labeled dialog with a real link on every step", async () => {
    serve({ completedSteps: ["connect-hubspot"] });
    render(<GetStartedDialog />);
    const dialog = await screen.findByRole("dialog", { name: "Get started with RevOps OS" });
    expect(dialog).toHaveAttribute("data-testid", "get-started-dialog");
    for (const step of GET_STARTED_STEPS) {
      expect(screen.getByRole("link", { name: step.actionLabel })).toHaveAttribute("href", step.href);
    }
    expect(screen.getByLabelText("Done")).toBeInTheDocument();
  });

  it("stays closed once the user chose Don't show again", async () => {
    serve({ gettingStartedDismissedAt: "2026-12-01T00:00:00Z" });
    render(<GetStartedDialog />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes on Not now and on Escape, and stays closed for the rest of the session without saving anything", async () => {
    serve({});
    const first = render(<GetStartedDialog />);
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    first.unmount();
    render(<GetStartedDialog />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("dialog")).toBeNull();

    useGetStartedStore.setState({ open: true });
    await screen.findByRole("dialog");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("saves Don't show again to the user's onboarding record and closes", async () => {
    serve({});
    render(<GetStartedDialog />);
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Don't show again" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(post?.[0]).toBe("/api/onboarding");
    expect(JSON.parse(post?.[1].body)).toEqual({ action: "dismiss-getting-started" });
  });

  it("keeps the window open and says so when the dismissal cannot be saved", async () => {
    serve({}, false);
    render(<GetStartedDialog />);
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Don't show again" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be saved");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("opens the related guide in a modal over the page, then returns to the steps", async () => {
    serve({});
    render(<GetStartedDialog />);
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: /Show guide: Review the pipeline/ }));
    const modal = await screen.findByRole("dialog", { name: "The Pipeline page and its tabs" });
    expect(modal).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open the full guide page/ })).toHaveAttribute("href", "/help/pipeline");
    fireEvent.keyDown(modal, { key: "Escape" });
    expect(await screen.findByRole("dialog", { name: "Get started with RevOps OS" })).toBeInTheDocument();
  });

  it("can be reopened from the help index", async () => {
    serve({ gettingStartedDismissedAt: "2026-12-01T00:00:00Z" });
    render(
      <>
        <GetStartedDialog />
        <HelpIndex />
      </>
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reopen the get started window" }));
    expect(await screen.findByRole("dialog", { name: "Get started with RevOps OS" })).toBeInTheDocument();
  });
});

describe("the reusable guide modal", () => {
  it("renders the guide content and a link to the full page, and closes through its callback", async () => {
    const onClose = vi.fn();
    render(<HelpGuideModal slug="quoting" onClose={onClose} />);
    const guide = getGuide("quoting")!;
    expect(await screen.findByRole("dialog", { name: guide.title })).toBeInTheDocument();
    expect(screen.getByText(guide.sections[0].heading)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Build a quote" })[0]).toHaveAttribute("href", "/quoting/build");
    fireEvent.click(screen.getByRole("link", { name: /Open the full guide page/ }));
    expect(onClose).toHaveBeenCalled();
  });

  it("renders nothing for no slug or an unknown slug", () => {
    const { rerender } = render(<HelpGuideModal slug={null} onClose={() => {}} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    rerender(<HelpGuideModal slug="nope" onClose={() => {}} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
