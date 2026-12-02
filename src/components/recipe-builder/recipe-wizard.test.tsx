import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { RecipeWizard } from "./recipe-wizard";
import type { RecipeConfig } from "@/types";

const SCHEMA = {
  objectTypes: ["deals"],
  properties: {
    deals: [
      { name: "amount", label: "Amount", type: "number" },
      { name: "dealstage", label: "Deal Stage", type: "enumeration" },
      { name: "closedate", label: "Close Date", type: "date" },
    ],
  },
};

const segmentBy = {
  alias: "Size band",
  fallbackLabel: "Other",
  buckets: [{ label: "Large", scope: { operator: "AND", rules: [{ field: "deals.amount", op: "gt", value: 100000 }] } }],
};

const initialConfig = {
  baseObject: "deals",
  joins: [],
  fields: [{ object: "deals", property: "dealstage", alias: "Deal Stage", sqlFunction: null }],
  computedFields: [],
  filters: { operator: "AND", rules: [] },
  groupBy: ["deals.dealstage"],
  orderBy: [],
  aggregations: [{ field: "deals.amount", function: "COUNT", alias: "Deals", distinct: true }],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
  segmentBy,
} as unknown as RecipeConfig;

function stubFetch(calls: string[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.startsWith("/api/schema")) return new Response(JSON.stringify(SCHEMA), { status: 200 });
      if (url.startsWith("/api/recipes/validate")) {
        return new Response(
          JSON.stringify({ valid: true, errors: [], warnings: [], rowPreview: 3 }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    })
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RecipeWizard edit round trip", () => {
  it("keeps segmentBy and the aggregation distinct flag when an existing recipe is edited and saved", async () => {
    stubFetch([]);
    const onSave = vi.fn();
    render(
      <RecipeWizard initialConfig={initialConfig} initialName="By stage" initialDescription="" onSave={onSave} />
    );
    for (let i = 0; i < 6; i++) fireEvent.click(await screen.findByRole("button", { name: /^Next/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Save Recipe/ }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const saved = onSave.mock.calls[0][0] as RecipeConfig;
    expect(saved.segmentBy).toEqual(segmentBy);
    expect(saved.aggregations[0].distinct).toBe(true);
  });
});

describe("RecipeWizard usability", () => {
  const blank = { ...initialConfig, fields: [], groupBy: [], aggregations: [], segmentBy: undefined } as unknown as RecipeConfig;

  it("defaults a new column alias to the HubSpot label and keeps one the user typed", async () => {
    stubFetch([]);
    render(<RecipeWizard initialConfig={blank} initialName="x" />);
    for (let i = 0; i < 2; i++) fireEvent.click(await screen.findByRole("button", { name: /^Next/ }));
    fireEvent.click(await screen.findByText("Close Date"));
    const alias = (await screen.findByPlaceholderText("Column alias")) as HTMLInputElement;
    expect(alias.value).toBe("Close Date");
    fireEvent.change(alias, { target: { value: "Closed on" } });
    fireEvent.click(screen.getByText("Amount"));
    const aliases = screen.getAllByPlaceholderText("Column alias") as HTMLInputElement[];
    expect(aliases.map((a) => a.value)).toEqual(["Closed on", "Amount"]);
  });

  it("lists the columns that will be dropped before aggregation is added", async () => {
    stubFetch([]);
    const withField = {
      ...blank,
      fields: [{ object: "deals", property: "dealstage", alias: "Deal Stage", sqlFunction: null }],
    } as unknown as RecipeConfig;
    render(<RecipeWizard initialConfig={withField} initialName="x" />);
    for (let i = 0; i < 4; i++) fireEvent.click(await screen.findByRole("button", { name: /^Next/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Add Aggregation/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Deal Stage");
    expect(screen.queryByPlaceholderText("Column name")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Add aggregation and drop/ }));
    expect(await screen.findByPlaceholderText("Column name")).toBeInTheDocument();
  });

  it("shows every validation error returned by a failed validate call", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.startsWith("/api/schema")
          ? new Response(JSON.stringify(SCHEMA), { status: 200 })
          : new Response(JSON.stringify({ error: "Forbidden", errors: ["first problem", "second problem"] }), { status: 403 })
      )
    );
    render(<RecipeWizard initialConfig={initialConfig} initialName="x" />);
    for (let i = 0; i < 6; i++) fireEvent.click(await screen.findByRole("button", { name: /^Next/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Test Recipe/ }));
    expect(await screen.findByText("first problem")).toBeInTheDocument();
    expect(screen.getByText("second problem")).toBeInTheDocument();
  });
  function stubValidate(body: unknown, status = 200) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.startsWith("/api/schema")
          ? new Response(JSON.stringify(SCHEMA), { status: 200 })
          : new Response(JSON.stringify(body), { status })
      )
    );
  }

  async function runTest() {
    render(<RecipeWizard initialConfig={initialConfig} initialName="x" />);
    for (let i = 0; i < 6; i++) fireEvent.click(await screen.findByRole("button", { name: /^Next/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Test Recipe/ }));
  }

  it("shows the sample rows and a truncation note when the recipe returns more than the sample", async () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ Stage: `stage-${i}`, Deals: i }));
    stubValidate({ valid: true, errors: [], warnings: [], rowPreview: 25, sampleRows: rows, sampleTruncated: true });
    await runTest();
    expect(await screen.findByText("stage-9")).toBeInTheDocument();
    expect(screen.getByText("Stage")).toBeInTheDocument();
    expect(screen.getByText("Showing the first 10 of 25 rows.")).toBeInTheDocument();
  });

  it("never renders a sample table when validation returns errors", async () => {
    stubValidate({ valid: false, errors: ["query failed"], warnings: [], rowPreview: 0, sampleRows: [], sampleTruncated: false });
    await runTest();
    expect(await screen.findByText("query failed")).toBeInTheDocument();
    expect(screen.queryByTestId("validation-sample")).toBeNull();
  });
});
