import { describe, expect, it } from "vitest";
import { MENU, activeSectionId, groupDashboards, isItemActive, visibleSections } from "./menu";

// Every page the flat 23-link menu offered before, plus the Help page that was added under Admin.
const OLD_MENU = [
  "/revenue-intelligence", "/pipeline", "/forecast", "/analytics", "/attribution", "/activity", "/funnel", "/team",
  "/account-health", "/gtm/plays", "/goals", "/data-quality", "/recipes", "/automation", "/datasets", "/subscriptions",
  "/products", "/reports", "/rev-rec", "/dashboards", "/alerts", "/audit", "/settings", "/help",
];

describe("the left menu definition", () => {
  it("keeps every page the old menu linked to, in seven sections, each exactly once", () => {
    const hrefs = MENU.flatMap((s) => s.items.map((i) => i.href));
    expect([...hrefs].sort()).toEqual([...OLD_MENU].sort());
    expect(MENU.map((s) => s.label)).toEqual(["Insights", "Dashboards", "Billing", "Data", "Automate", "GTM", "Admin"]);
  });

  it("finds the section of the current page, including pages beneath it", () => {
    expect(activeSectionId("/forecast")).toBe("insights");
    expect(activeSectionId("/recipes/abc")).toBe("data");
    expect(activeSectionId("/gtm/signals")).toBe("gtm");
    expect(activeSectionId("/dashboards")).toBe("dashboards");
    expect(activeSectionId("/onboarding")).toBeNull();
    expect(activeSectionId(null)).toBeNull();
  });

  it("drops role-hidden pages and any section left empty, while Help stays visible to every role", () => {
    const s = visibleSections(["/audit", "/settings", "/products"]);
    expect(s.find((x) => x.id === "admin")?.items.map((i) => i.href)).toEqual(["/help"]);
    expect(visibleSections(["/audit", "/settings", "/help"]).map((x) => x.id)).not.toContain("admin");
    expect(s.find((x) => x.id === "billing")?.items.map((i) => i.href)).toEqual(["/subscriptions", "/rev-rec"]);
  });

  it("splits dashboards into premade, yours and shared, by name", () => {
    const rows = [
      { id: "1", name: "Sales overview", isDefault: true, createdBy: null },
      { id: "2", name: "Board pack", isDefault: false, createdBy: "me" },
      { id: "3", name: "Alex's deals", isDefault: false, createdBy: "alex" },
      { id: "4", name: "Legacy", isDefault: false, createdBy: null },
      { id: "5", name: "Activity", isDefault: true, createdBy: "me" },
    ];
    expect(groupDashboards(rows, "me")).toEqual({
      premade: [{ id: "5", name: "Activity" }, { id: "1", name: "Sales overview" }],
      yours: [{ id: "2", name: "Board pack" }],
      shared: [{ id: "3", name: "Alex's deals" }, { id: "4", name: "Legacy" }],
    });
  });
});

describe("active menu item", () => {
  const quoting = ["/quoting", "/quoting/build", "/quoting/approvals"];
  const active = (pathname: string) => quoting.filter((href) => isItemActive(pathname, href, quoting));

  it("highlights only the most specific item when a parent href prefix-matches a child page", () => {
    expect(active("/quoting")).toEqual(["/quoting"]);
    expect(active("/quoting/build")).toEqual(["/quoting/build"]);
    expect(active("/quoting/approvals")).toEqual(["/quoting/approvals"]);
    expect(active("/quoting/review/abc")).toEqual(["/quoting"]);
  });

  it("never matches a sibling that only shares a name prefix", () => {
    expect(isItemActive("/quotingx", "/quoting", quoting)).toBe(false);
    expect(isItemActive(null, "/quoting", quoting)).toBe(false);
  });
});
