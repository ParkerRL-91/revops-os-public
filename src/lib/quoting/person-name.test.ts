import { describe, it, expect } from "vitest";
import { personFirstName } from "./person-name";

describe("personFirstName", () => {
  it("greets by the first word of a real name", () => {
    expect(personFirstName("Jane Doe", "jane@example.com")).toBe("Jane");
  });

  it("falls back to the email local part when the name is empty", () => {
    expect(personFirstName(null, "dana@example.com")).toBe("dana");
  });

  it("returns undefined for service and handle-like names", () => {
    expect(personFirstName("Admin", "admin@example.com")).toBeUndefined();
    expect(personFirstName(null, "sales@example.com")).toBeUndefined();
    expect(personFirstName(null, "j.smith99@example.com")).toBeUndefined();
  });
});
