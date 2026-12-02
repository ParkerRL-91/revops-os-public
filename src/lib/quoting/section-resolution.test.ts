import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { missingMandatorySections, resolvePayloadSections, templateOrder, toggledSections, type ResolvableSection } from "./section-resolution";

const section = (sectionId: string, sortOrder: number, matched: boolean, hasRule = false): ResolvableSection => ({
  sectionId,
  name: sectionId,
  html: `<p>${sectionId}</p>`,
  matched,
  hasRule,
  sortOrder,
});

const SECTIONS = [section("a", 1, true), section("b", 2, false), section("rule-on", 3, true, true), section("c", 4, false)];
const TEMPLATE = {
  name: "T",
  sections: [
    { sectionId: "c", sortOrder: 0, mandatory: false, defaultOn: true },
    { sectionId: "a", sortOrder: 1, mandatory: true, defaultOn: null },
    { sectionId: "b", sortOrder: 2, mandatory: false, defaultOn: null },
  ],
};
const empty = { order: [], overrides: {}, edits: {}, customSections: {} };

describe("resolvePayloadSections", () => {
  it("resolves an empty order to the template order with the template defaults", () => {
    const result = resolvePayloadSections(empty, SECTIONS, TEMPLATE);
    expect(result.ok && result.resolved.map((s) => s.sectionId)).toEqual(["c", "a"]);
    expect(result.ok && result.overrides).toEqual({ toggles: {}, edited: [], custom: [] });
  });

  it("uses the library sort order when there is no template", () => {
    expect(templateOrder(null, SECTIONS)).toEqual(["a", "b", "rule-on", "c"]);
    const result = resolvePayloadSections(empty, SECTIONS, null);
    expect(result.ok && result.resolved.map((s) => s.sectionId)).toEqual(["a", "rule-on"]);
  });

  it("keeps a mandatory section on whatever the overrides say", () => {
    const result = resolvePayloadSections({ ...empty, overrides: { a: false } }, SECTIONS, TEMPLATE);
    expect(result.ok && result.resolved.map((s) => s.sectionId)).toContain("a");
    expect(result.ok && result.overrides.toggles).toEqual({});
  });

  it("records a template section removed from an explicit order as a toggle", () => {
    const result = resolvePayloadSections({ ...empty, order: ["a", "b"] }, SECTIONS, TEMPLATE);
    expect(result.ok && result.overrides.toggles).toEqual({ c: false });
  });

  it("refuses an edited section that left the library, and skips an unedited one", () => {
    expect(resolvePayloadSections({ ...empty, order: ["a", "gone"] }, SECTIONS, TEMPLATE).ok).toBe(true);
    const refused = resolvePayloadSections({ ...empty, order: ["a", "gone"], edits: { gone: "<p>x</p>" } }, SECTIONS, TEMPLATE);
    expect(refused.ok).toBe(false);
  });
});

describe("missingMandatorySections", () => {
  it("names template-mandatory sections that are not present", () => {
    expect(missingMandatorySections(TEMPLATE, ["c"])).toEqual(["a"]);
    expect(missingMandatorySections(TEMPLATE, ["a"])).toEqual([]);
    expect(missingMandatorySections(null, [])).toEqual([]);
  });
});

describe("guard: one section baseline", () => {
  it("assembly.ts decides inclusion and toggles only through resolvePayloadSections", () => {
    const source = readFileSync(join(__dirname, "assembly.ts"), "utf8");
    expect(source).toContain("resolvePayloadSections(");
    expect(source).not.toMatch(/sectionBaseSelected|\.filter\(\(s\) => s\.matched\)/);
  });
});

describe("toggledSections", () => {
  it("names each toggled section with whether the rep switched it on or off", () => {
    expect(toggledSections({ c: false, b: true }, SECTIONS)).toEqual([
      { sectionId: "c", name: "c", included: false },
      { sectionId: "b", name: "b", included: true },
    ]);
  });
});

