import { describe, it, expect } from "vitest";
import {
  filterFieldsByRole,
  getRestrictedFields,
  scopeVisibilityConfig,
} from "./field-visibility";

describe("filterFieldsByRole", () => {
  const properties = {
    dealname: "Acme Corp",
    amount: "100000",
    commission: "15000",
    stage: "negotiation",
    secret_field: "classified",
  };

  const config = {
    amount: "manager" as const,
    commission: "admin" as const,
    secret_field: "admin" as const,
  };

  it("shows all fields to admin", () => {
    const result = filterFieldsByRole(properties, config, "admin");
    expect(Object.keys(result)).toHaveLength(5);
    expect(result.amount).toBe("100000");
    expect(result.commission).toBe("15000");
  });

  it("hides admin fields from manager", () => {
    const result = filterFieldsByRole(properties, config, "manager");
    expect(result.dealname).toBe("Acme Corp");
    expect(result.amount).toBe("100000");
    expect(result.commission).toBeUndefined();
    expect(result.secret_field).toBeUndefined();
  });

  it("hides manager and admin fields from viewer", () => {
    const result = filterFieldsByRole(properties, config, "viewer");
    expect(result.dealname).toBe("Acme Corp");
    expect(result.stage).toBe("negotiation");
    expect(result.amount).toBeUndefined();
    expect(result.commission).toBeUndefined();
  });

  it("shows all fields when no config", () => {
    const result = filterFieldsByRole(properties, null, "viewer");
    expect(Object.keys(result)).toHaveLength(5);
  });

  it("shows all fields when config is empty", () => {
    const result = filterFieldsByRole(properties, {}, "viewer");
    expect(Object.keys(result)).toHaveLength(5);
  });
});

describe("getRestrictedFields", () => {
  const config = {
    amount: "manager" as const,
    commission: "admin" as const,
  };

  it("returns restricted fields for viewer", () => {
    const restricted = getRestrictedFields(config, "viewer");
    expect(restricted).toContain("amount");
    expect(restricted).toContain("commission");
  });

  it("returns only admin fields for manager", () => {
    const restricted = getRestrictedFields(config, "manager");
    expect(restricted).not.toContain("amount");
    expect(restricted).toContain("commission");
  });

  it("returns empty for admin", () => {
    const restricted = getRestrictedFields(config, "admin");
    expect(restricted).toHaveLength(0);
  });

  it("returns empty for null config", () => {
    expect(getRestrictedFields(null, "viewer")).toHaveLength(0);
  });
});

describe("scopeVisibilityConfig", () => {
  const globalConfig = {
    "deals.amount": "manager" as const,
    "deals.commission": "admin" as const,
    "contacts.email": "manager" as const,
  };

  it("extracts only keys for the given object type, stripping the prefix", () => {
    const scoped = scopeVisibilityConfig(globalConfig, "deals");
    expect(scoped).toEqual({ amount: "manager", commission: "admin" });
  });

  it("returns an empty object when no keys match the object type", () => {
    const scoped = scopeVisibilityConfig(globalConfig, "companies");
    expect(scoped).toEqual({});
  });

  it("returns an empty object for null/undefined config", () => {
    expect(scopeVisibilityConfig(null, "deals")).toEqual({});
    expect(scopeVisibilityConfig(undefined, "deals")).toEqual({});
  });
});
