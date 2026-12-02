import { describe, it, expect } from "vitest";
import { templateContentChanged, changedTemplateFields, stableStringify } from "./templates";

// A template version bump 409s every builder mid-quote on that template, so it
// must mean the content really changed. The stored configs come back from a
// Postgres jsonb column, which sorts keys rather than preserving insertion
// order, so comparing raw JSON.stringify reported a change on a save with no
// edits at all.
describe("templateContentChanged ignores jsonb key reordering", () => {
  const sections = [{ sectionId: "contract-term", sortOrder: 0, mandatory: false, defaultOn: null }];
  const existing = {
    // Keys as jsonb hands them back: sorted by length, then bytewise.
    columnConfig: { columns: [{ key: "name", label: "Product" }], showTotals: true },
    headerConfig: { fields: ["dealname"] },
    styleConfig: null,
    sections: sections.map((s) => ({ ...s })),
  } as never;
  const next = {
    // The same content, built in the editor's own key order.
    columnConfig: { showTotals: true, columns: [{ label: "Product", key: "name" }] },
    headerConfig: { fields: ["dealname"] },
    styleConfig: null,
    sections: sections.map((s) => ({ ...s })),
  } as never;

  it("reports no change when only key order differs", () => {
    expect(templateContentChanged(existing, next)).toBe(false);
    expect(changedTemplateFields({ ...(existing as object), name: "T", description: null, active: true } as never, {
      ...(next as object),
      name: "T",
      description: null,
      active: true,
    } as never)).toEqual([]);
  });

  it("still reports a real change", () => {
    expect(
      templateContentChanged(existing, {
        ...(next as object),
        columnConfig: { showTotals: false, columns: [{ label: "Product", key: "name" }] },
      } as never),
    ).toBe(true);
    expect(
      templateContentChanged(existing, {
        ...(next as object),
        sections: [{ sectionId: "taxes", sortOrder: 0, mandatory: false, defaultOn: null }],
      } as never),
    ).toBe(true);
  });

  it("sorts nested keys too, and leaves array order alone", () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(stableStringify([{ b: 1, a: 2 }, 3])).toBe('[{"a":2,"b":1},3]');
    expect(stableStringify([1, 2])).not.toBe(stableStringify([2, 1]));
  });
});
