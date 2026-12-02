import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ErrorState } from "./error-state";

describe("ErrorState", () => {
  it("renders a default title and the message", () => {
    render(<ErrorState message="HTTP 500" />);
    expect(screen.getByText("Could not load data")).toBeInTheDocument();
    expect(screen.getByText("HTTP 500")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("calls onRetry from the Retry button", () => {
    const onRetry = vi.fn();
    render(<ErrorState title="Could not load pipeline" onRetry={onRetry} />);
    expect(screen.getByText("Could not load pipeline")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("is not the empty state: no settings link and no sync prompt", () => {
    render(<ErrorState message="Unauthorized" onRetry={() => {}} />);
    expect(screen.queryByText(/settings/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/sync/i)).not.toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("has no button without onRetry, and a compact layout", () => {
    const { container } = render(<ErrorState compact message="Network error" />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(container.querySelector(".py-16")).toBeNull();
    expect(screen.getByText("Network error")).toBeInTheDocument();
  });
});
