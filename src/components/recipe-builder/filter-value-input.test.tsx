import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { FilterValueInput } from "./filter-value-input";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FilterValueInput", () => {
  it("offers labeled stage options instead of raw IDs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ fieldOptions: { dealstage: [{ value: "123", label: "Closed Won" }] } }), { status: 200 })
      )
    );
    render(<FilterValueInput control="enum" value="" onChange={() => {}} objectType="deals" property="dealstage" />);
    expect(await screen.findByRole("option", { name: "Closed Won" })).toBeInTheDocument();
  });

  it("says so, and falls back to typing, when the values cannot be loaded", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "boom" }), { status: 500 })));
    render(<FilterValueInput control="enum" value="" onChange={() => {}} objectType="deals" property="hs_analytics_source" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("boom");
    expect(screen.getByRole("textbox")).toBeInTheDocument();
  });

  it("shows an error, not an empty list, when an ok response has a non-JSON body", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>oops</html>", { status: 200 })));
    render(<FilterValueInput control="enum" value="" onChange={() => {}} objectType="deals" property="hs_analytics_source" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("not valid JSON");
  });

  it("renders a numeric input for number properties", () => {
    render(<FilterValueInput control="number" value="abc" onChange={() => {}} objectType="deals" property="amount" />);
    expect(screen.getByLabelText("Number")).toHaveAttribute("type", "number");
  });

  const stubOptions = (opts: { value: string; label: string }[]) =>
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ options: opts }), { status: 200 })));

  it("keeps a saved enum value that is no longer an option visible and warns about it", async () => {
    stubOptions([{ value: "web", label: "Web" }]);
    render(<FilterValueInput control="enum" value="legacy" onChange={() => {}} objectType="deals" property="hs_analytics_source" />);
    expect(await screen.findByRole("option", { name: "legacy (no longer available)" })).toBeInTheDocument();
    expect(screen.getByRole("combobox")).toHaveValue("legacy");
    expect(screen.getByRole("alert")).toHaveTextContent("not in the current options");
  });

  it("does not warn when the saved enum value is a current option", async () => {
    stubOptions([{ value: "web", label: "Web" }]);
    render(<FilterValueInput control="enum" value="web" onChange={() => {}} objectType="deals" property="hs_analytics_source" />);
    await screen.findByRole("option", { name: "Web" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("stores multi-select values as an array so a value containing a comma stays one value", async () => {
    stubOptions([
      { value: "A,B", label: "A and B" },
      { value: "C", label: "C" },
    ]);
    const onChange = vi.fn();
    render(<FilterValueInput control="enum-multi" value={[]} onChange={onChange} objectType="deals" property="hs_analytics_source" />);
    fireEvent.click(await screen.findByRole("button", { name: "A and B" }));
    expect(onChange).toHaveBeenLastCalledWith(["A,B"]);
  });

  it("shows an array value containing a comma as one pressed option", async () => {
    stubOptions([
      { value: "A,B", label: "A and B" },
      { value: "C", label: "C" },
    ]);
    render(<FilterValueInput control="enum-multi" value={["A,B"]} onChange={() => {}} objectType="deals" property="hs_analytics_source" />);
    expect(await screen.findByRole("button", { name: "A and B" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "C" })).toHaveAttribute("aria-pressed", "false");
  });

  it("flags a saved multi-select value that is no longer an option", async () => {
    stubOptions([{ value: "web", label: "Web" }]);
    render(<FilterValueInput control="enum-multi" value={["web", "gone"]} onChange={() => {}} objectType="deals" property="hs_analytics_source" />);
    expect(await screen.findByRole("button", { name: "gone (no longer available)" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("not in the current options");
  });
});
