import { describe, expect, it } from "vitest";
import type { NavContext } from "@/lib/navigation/context";
import { canSeeHomeQuoteWidget } from "./home-quote-access";

const nav = (over: Partial<NavContext> = {}): NavContext => ({
  orgId: "o1", userId: "u1", role: "viewer", userType: "revops", userName: "Vic", userEmail: "v@example.com",
  enabledModules: ["revops", "quoting"], roleRestrictions: [], typeLayout: {}, userOverrides: {},
  ...over,
} as NavContext);

describe("the home quote widget's visibility", () => {
  it("shows with Quoting on for a viewer", () => {
    expect(canSeeHomeQuoteWidget(nav())).toBe(true);
  });

  it("is absent with Quoting off", () => {
    expect(canSeeHomeQuoteWidget(nav({ enabledModules: ["revops"] }))).toBe(false);
  });

  it("is absent when the role's page restrictions hide the quote board", () => {
    expect(canSeeHomeQuoteWidget(nav({ roleRestrictions: ["/quoting"] }))).toBe(false);
  });
});
