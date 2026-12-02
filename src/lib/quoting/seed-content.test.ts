/**
 * Guard: seeded section bodies never render a blank token or example company text. A
 * missing token renders as empty text, so a token used outside an {{#if}} block
 * must always have a value: a seeded admin variable or a variable computeVariables always sets.
 */
import { describe, expect, it } from "vitest";
import seedSections from "./defaults/seed-sections.json";
import seedVariables from "./defaults/seed-variables.json";
import { substituteTokensEscaped } from "./render";
import { computeVariables } from "./rules/tokens";

const ALWAYS_COMPUTED = Object.keys(computeVariables({ deal: {}, company: {}, lineItems: [] }));
const ALWAYS_DEFINED = new Set([...ALWAYS_COMPUTED, ...seedVariables.variables.map((v) => v.name)]);

function stripConditionals(body: string): string {
  let out = body;
  for (let previous = ""; previous !== out; ) {
    previous = out;
    out = out.replace(/\{\{\s*#if[^}]*\}\}((?:(?!\{\{\s*#if)[\s\S])*?)\{\{\s*\/if\s*\}\}/g, "");
  }
  return out;
}

describe("seeded section bodies", () => {
  for (const [bundle, sections] of [
    ["default", seedSections.sections],
  ] as const) {
    it(`use only always-defined tokens outside conditionals (${bundle})`, () => {
      const unsafe = (sections as Array<{ section_id: string; body?: string }>).flatMap((s) =>
        [...stripConditionals(s.body ?? "").matchAll(/\{\{\s*(\w+(?:\.\w+)?)\s*\}\}/g)]
          .map((m) => m[1])
          .filter((token) => !ALWAYS_DEFINED.has(token))
          .map((token) => `${s.section_id}: {{${token}}}`)
      );
      expect(unsafe).toEqual([]);
    });
  }

  const contractTerm = seedSections.sections.find((s) => s.section_id === "contract-term")!;
  const render = (deal: Record<string, string>) => {
    const ctx = { deal, company: {}, lineItems: [] };
    const variables = { ...Object.fromEntries(seedVariables.variables.map((v) => [v.name, v.value])), ...computeVariables(ctx) };
    return substituteTokensEscaped(contractTerm.body, variables, ctx);
  };

  it("states the contract term when the deal has contract dates", () => {
    expect(render({ contract_start_date: "2026-01-01", contract_end_date: "2027-01-01" })).toContain(
      "This agreement is effective from 2026-01-01 to 2027-01-01 (12 months)."
    );
  });

  it("leaves no blank fragment when the deal has no contract dates", () => {
    const html = render({});
    expect(html).not.toMatch(/from\s+to|\(\s*months\)/);
    expect(html).toContain("Unless either party gives written notice");
  });
});
