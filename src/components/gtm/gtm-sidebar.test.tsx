import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { GtmSidebar } from "./gtm-sidebar";

const mockPathname = vi.fn(() => "/gtm/plays");
vi.mock("next/navigation", () => ({ usePathname: () => mockPathname() }));

describe("the GTM sidebar", () => {
  it("offers the places this workspace goes, and no link to a page that does not exist", () => {
    render(<GtmSidebar />);
    for (const name of ["Plays", "Runs", "Lists", "Signals", "Reports", "Sources & credits"]) {
      expect(screen.getByRole("link", { name })).toBeInTheDocument();
    }
    expect(screen.getByRole("link", { name: "Runs" })).toHaveAttribute("href", "/gtm/runs");
  });

  it("always offers the way back to the revenue side", () => {
    // A separate workspace that cannot be left is a trap, not a workspace.
    render(<GtmSidebar />);
    expect(screen.getByRole("link", { name: "Revenue workspace" })).toHaveAttribute("href", "/pipeline");
  });

  it("marks the current page for a screen reader, not only with color", () => {
    render(<GtmSidebar />);
    expect(screen.getByRole("link", { name: "Plays" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Sources & credits" })).not.toHaveAttribute("aria-current");
  });

  it("keeps the section marked current on a page beneath it", () => {
    mockPathname.mockReturnValueOnce("/gtm/plays/play-1");
    render(<GtmSidebar />);
    expect(screen.getByRole("link", { name: "Plays" })).toHaveAttribute("aria-current", "page");
  });

  it("does not mark a section current just because another path starts with its name", () => {
    mockPathname.mockReturnValueOnce("/gtm/plays-archive");
    render(<GtmSidebar />);
    expect(screen.getByRole("link", { name: "Plays" })).not.toHaveAttribute("aria-current");
  });
});
