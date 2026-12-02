import { describe, it, expect } from "vitest";
import { validateVariableInput, mergeVariables } from "./variables";

describe("validateVariableInput", () => {
  it("accepts a slug name with a value", () => {
    const result = validateVariableInput(
      { name: "support_tier", value: "Premium" },
      { validateNameField: true },
    );
    expect(result.value).toEqual({
      name: "support_tier",
      value: "Premium",
      description: null,
      active: true,
    });
  });

  it("rejects a non-slug name", () => {
    const result = validateVariableInput({ name: "Support Tier", value: "x" }, { validateNameField: true });
    expect(result.value).toBeUndefined();
    expect(result.errors.name?.[0]).toMatch(/slug-like/);
  });

  it("rejects a reserved computed-variable name and lists the reserved names", () => {
    const result = validateVariableInput({ name: "is_renewal", value: "x" }, { validateNameField: true });
    expect(result.value).toBeUndefined();
    expect(result.errors.name?.[0]).toContain("reserved");
    expect(result.errors.name?.[0]).toContain("is_multi_year");
  });

  it("rejects a value over 2000 characters", () => {
    const result = validateVariableInput(
      { name: "n", value: "x".repeat(2001) },
      { validateNameField: true },
    );
    expect(result.errors.value?.[0]).toMatch(/2000 characters/);
  });

  it("skips name validation on update", () => {
    const result = validateVariableInput({ value: "new" }, { validateNameField: false });
    expect(result.value?.value).toBe("new");
  });
});

describe("mergeVariables", () => {
  it("lets a computed variable win a name collision", () => {
    const merged = mergeVariables({ is_renewal: "admin-value", extra: "kept" }, { is_renewal: true });
    expect(merged.is_renewal).toBe(true);
    expect(merged.extra).toBe("kept");
  });
});
