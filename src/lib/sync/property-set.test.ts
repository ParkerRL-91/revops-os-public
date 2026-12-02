import { describe, expect, it } from "vitest";
import { needsFullRefetch } from "./property-set";

describe("deciding when a sync must refetch everything", () => {
  it("refetches when nothing has been recorded for this object type yet", () => {
    expect(needsFullRefetch(null, ["email"])).toBe(true);
  });

  it("refetches when a property was added, so existing records get it", () => {
    expect(needsFullRefetch(["email", "firstname"], ["email", "firstname", "jobtitle"])).toBe(true);
  });

  it("stays incremental when the list is unchanged, reordered or only lost properties", () => {
    expect(needsFullRefetch(["email", "firstname"], ["firstname", "email"])).toBe(false);
    expect(needsFullRefetch(["email", "firstname", "phone"], ["email"])).toBe(false);
  });
});
