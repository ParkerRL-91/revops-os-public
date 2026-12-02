import { describe, it, expect } from "vitest";
import { requireRole } from "./permissions";
import { hasRole } from "./roles";

describe("hasRole", () => {
  it("orders viewer < manager < admin", () => {
    expect(hasRole("viewer", "viewer")).toBe(true);
    expect(hasRole("viewer", "manager")).toBe(false);
    expect(hasRole("manager", "manager")).toBe(true);
    expect(hasRole("manager", "admin")).toBe(false);
    expect(hasRole("admin", "manager")).toBe(true);
    expect(hasRole("admin", "admin")).toBe(true);
  });

  it("fails closed for unknown, empty and missing roles", () => {
    for (const role of ["rep", "", "ADMIN", undefined, null]) {
      expect(hasRole(role as string | undefined, "viewer")).toBe(false);
    }
  });
});

describe("requireRole", () => {
  it("returns null when the role is sufficient", () => {
    expect(requireRole({ role: "admin" }, "manager")).toBeNull();
  });

  it("returns a 403 naming the required role and the action", async () => {
    const res = requireRole({ role: "viewer" }, "manager", "run recipes");
    expect(res?.status).toBe(403);
    expect(await res?.json()).toEqual({ error: "Manager access is required to run recipes", requiredRole: "manager" });
  });

  it("phrases the message without an action", async () => {
    const res = requireRole({ role: "manager" }, "admin");
    expect((await res?.json()).error).toBe("Admin access is required");
  });
});
