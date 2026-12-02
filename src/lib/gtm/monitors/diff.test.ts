import { describe, expect, it } from "vitest";
import type { ProviderPerson } from "../providers/types";
import { checksPerMonth, diffJob, diffNewPeople, isStorableCountry, jobStateOf, nextCheckAfter } from "./diff";

const person = (over: Partial<ProviderPerson>): ProviderPerson => ({
  providerId: "p-1", firstName: "Ada", lastName: "Lane", fullName: "Ada Lane", title: "Sales Director", seniority: null,
  department: null, email: null, emailStatus: "not_revealed", linkedinUrl: null, countryCode: "US",
  companyDomain: "lakeside.example", companyName: "Lakeside", raw: {}, ...over,
});

describe("isStorableCountry", () => {
  it("never stores UK, EEA, Swiss or unknown-country people", () => {
    for (const c of ["GB", "uk", "DE", "nl", "CH", "NO", "IS", null, ""]) expect(isStorableCountry(c), String(c)).toBe(false);
    for (const c of ["US", "ca", "AU", "QA"]) expect(isStorableCountry(c), c).toBe(true);
  });
});

describe("diffNewPeople", () => {
  it("records a baseline on the first check and emits nothing", () => {
    const d = diffNewPeople(null, [person({}), person({ providerId: "p-2", countryCode: "GB" })]);
    expect(d).toMatchObject({ baseline: true, newPeople: [], hiddenIncrease: 0, state: { seen: ["p-1"], hidden: 1 } });
  });

  it("emits only people not seen before, and stores no personal data for non-storable ones", () => {
    const d = diffNewPeople({ seen: ["p-1"], hidden: 1 }, [
      person({}),
      person({ providerId: "p-3", fullName: "Bo Grant", title: "Account Executive", countryCode: "AU" }),
      person({ providerId: "p-4", countryCode: "DE" }),
      person({ providerId: "p-5", countryCode: null }),
    ]);
    expect(d.newPeople.map((p) => p.name)).toEqual(["Bo Grant"]);
    expect(d.hiddenIncrease).toBe(1);
    expect(JSON.stringify(d.state)).not.toContain("p-4");
  });

  it("does not signal when people leave", () => {
    expect(diffNewPeople({ seen: ["p-1", "p-9"], hidden: 3 }, [person({})])).toMatchObject({ newPeople: [], hiddenIncrease: 0 });
  });
});

describe("diffJob", () => {
  const at = (domain: string | null, name: string | null, title: string | null) => jobStateOf(person({ companyDomain: domain, companyName: name, title }));

  it("baselines first, then reports a move when the employer domain changes", () => {
    expect(diffJob(null, at("acme.example", "Acme Corp", "Sales Director"))).toMatchObject({ baseline: true, change: null });
    const d = diffJob(at("acme.example", "Acme Corp", "Sales Director"), at("globex.example", "Globex", "Head of Revenue"));
    expect(d.change).toMatchObject({ kind: "moved", from: { employerDomain: "acme.example" }, to: { employerDomain: "globex.example" } });
  });

  it("treats a subdomain of the same employer as no move", () => {
    expect(diffJob(at("acme.example", "Acme", "X"), at("eu.acme.example", "Acme", "X")).change).toBeNull();
  });

  it("reports a title change at the same employer, ignoring case and spacing", () => {
    expect(diffJob(at("initech.example", "Initech", "sales  director"), at("initech.example", "Initech", "Sales Director")).change).toBeNull();
    expect(diffJob(at("initech.example", "Initech", "Sales Director"), at("initech.example", "Initech", "Director of Revenue")).change?.kind).toBe("title_changed");
  });

  it("never claims a move on missing employer data", () => {
    expect(diffJob(at("initech.example", "Initech", "X"), at(null, null, "X")).change).toBeNull();
  });
});

describe("cadence", () => {
  it("computes checks per month and the next check date in UTC", () => {
    expect(checksPerMonth("weekly")).toBe(4.35);
    expect(checksPerMonth("monthly")).toBe(1);
    expect(nextCheckAfter(new Date("2026-01-31T10:00:00Z"), "weekly").toISOString()).toBe("2026-02-07T10:00:00.000Z");
    expect(nextCheckAfter(new Date("2026-11-06T10:00:00Z"), "monthly").toISOString()).toBe("2026-12-06T10:00:00.000Z");
  });
});
