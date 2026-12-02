import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ContextHelpLink } from "./context-help-link";
import { GuideView } from "./guide-view";
import { HelpIndex } from "./help-index";
import { getGuide } from "@/lib/help";

const mockPathname = vi.fn<() => string | null>(() => "/pipeline");
vi.mock("next/navigation", () => ({ usePathname: () => mockPathname() }));

describe("the Help link on app pages", () => {
  it("points at the guide for the current page", () => {
    mockPathname.mockReturnValueOnce("/pipeline");
    render(<ContextHelpLink />);
    expect(screen.getByRole("link", { name: "Help" })).toHaveAttribute("href", "/help/pipeline");
  });

  it("renders nothing on a page without a guide", () => {
    mockPathname.mockReturnValueOnce("/help");
    const { container } = render(<ContextHelpLink />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("the help index", () => {
  it("lists the guides and narrows them with the search box", () => {
    render(<HelpIndex />);
    expect(screen.getByRole("link", { name: /The Pipeline page and its tabs/ })).toHaveAttribute("href", "/help/pipeline");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search the guides" }), { target: { value: "lawful basis" } });
    expect(screen.getAllByRole("link")).toHaveLength(1);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search the guides" }), { target: { value: "zzzznotaword" } });
    expect(screen.getByText(/No guide mentions every word/)).toBeInTheDocument();
  });
});

describe("a guide page", () => {
  it("links straight to the real pages it describes and to related guides", () => {
    render(<GuideView guide={getGuide("pipeline")!} />);
    expect(screen.getByRole("link", { name: "Open the Pipeline page" })).toHaveAttribute("href", "/pipeline");
    expect(screen.getByRole("link", { name: "Add a quota in Settings" })).toHaveAttribute("href", "/settings#quotas");
    expect(screen.getByRole("link", { name: "Forecast console: forecast mode" })).toHaveAttribute("href", "/help/forecasting");
  });
});
