import { describe, expect, it } from "vitest";
import {
  DEFAULT_ROUTING,
  businessDueAt,
  businessHoursBetween,
  deadlineDaysFor,
  deadlineKeyOf,
  parseRoutingSettings,
  resolveOwner,
  type OwnerInfo,
} from "./routing";

const owners = new Map<string, OwnerInfo>([
  ["d1", { id: "d1", name: "Dee Deal", email: "dee@x.example" }],
  ["c1", { id: "c1", name: "Cal Contact", email: "cal@x.example" }],
  ["k1", { id: "k1", name: "Kim Company", email: "kim@x.example" }],
  ["noemail", { id: "noemail", name: "Nora Noemail", email: null }],
  ["p1", { id: "p1", name: "Pool One", email: "p1@x.example" }],
  ["p2", { id: "p2", name: "Pool Two", email: "p2@x.example" }],
  ["p3", { id: "p3", name: "Pool Three", email: "p3@x.example" }],
]);

describe("resolveOwner", () => {
  const ids = { dealOwnerId: "d1", contactOwnerId: "c1", companyOwnerId: "k1" };

  it("routes a deal signal to the deal owner first and a contact signal to the contact owner", () => {
    expect(resolveOwner("deal_contact_left", ids, owners, [], 0).assignment).toMatchObject({ ownerId: "d1", reason: "deal_owner" });
    expect(resolveOwner("person_moved", ids, owners, [], 0).assignment).toMatchObject({ ownerId: "c1", reason: "contact_owner" });
  });

  it("falls back from contact owner to company owner, and ignores the deal owner for non-deal types", () => {
    expect(resolveOwner("new_target_person", { dealOwnerId: "d1", contactOwnerId: null, companyOwnerId: "k1" }, owners, [], 0).assignment).toMatchObject({
      ownerId: "k1",
      reason: "company_owner",
    });
    expect(resolveOwner("person_moved", { dealOwnerId: "d1", contactOwnerId: null, companyOwnerId: null }, owners, [], 0).assignment).toMatchObject({
      ownerId: null,
      reason: "unassigned",
    });
  });

  it("sends an owner missing from the cache to the pool with a note (lookup miss)", () => {
    const r = resolveOwner("person_moved", { contactOwnerId: "ghost" }, owners, ["p1"], 0);
    expect(r.assignment).toMatchObject({ ownerId: "p1", reason: "pool", note: "Owner no longer active in HubSpot" });
  });

  it("sends an owner with no email to the pool with a note naming them", () => {
    const r = resolveOwner("person_moved", { contactOwnerId: "noemail" }, owners, ["p1"], 0);
    expect(r.assignment).toMatchObject({ ownerId: "p1", reason: "pool", note: "HubSpot owner Nora Noemail has no email address" });
  });

  it("rotates unowned signals evenly across the pool in creation order", () => {
    const pool = ["p1", "p2", "p3"];
    let cursor = 0;
    const counts = new Map<string, number>();
    for (let i = 0; i < 10; i++) {
      const r = resolveOwner("new_target_person", {}, owners, pool, cursor);
      cursor = r.nextCursor;
      counts.set(r.assignment.ownerId!, (counts.get(r.assignment.ownerId!) ?? 0) + 1);
    }
    expect([...counts.values()].sort()).toEqual([3, 3, 4]);
    expect(counts.get("p1")).toBe(4);
  });

  it("leaves unowned signals unassigned when there is no pool, without moving the cursor", () => {
    const r = resolveOwner("new_target_person", {}, owners, [], 7);
    expect(r.assignment).toMatchObject({ ownerId: null, reason: "unassigned" });
    expect(r.nextCursor).toBe(7);
  });

  it("skips pool members that have left the owners cache", () => {
    const r = resolveOwner("new_target_person", {}, owners, ["gone", "p2"], 0);
    expect(r.assignment.ownerId).toBe("p2");
  });
});

describe("businessDueAt", () => {
  it("skips the weekend and keeps the clock time: Friday 16:00 + 2 business days → Tuesday 16:00", () => {
    const fri = new Date("2026-11-06T16:00:00Z");
    expect(businessDueAt(fri, 2, "UTC").toISOString()).toBe("2026-11-10T16:00:00.000Z");
  });

  it("counts from a Saturday as if the next business day were day one", () => {
    expect(businessDueAt(new Date("2026-11-07T10:00:00Z"), 2, "UTC").toISOString()).toBe("2026-11-10T10:00:00.000Z");
  });

  it("uses the routing timezone's weekdays, not UTC's", () => {
    // 2026-11-06 23:30 in New York is Saturday 04:30 UTC, but still Friday locally.
    const created = new Date("2026-11-07T04:30:00Z");
    expect(businessDueAt(created, 1, "America/New_York").toISOString()).toBe("2026-11-10T04:30:00.000Z");
    expect(businessDueAt(created, 1, "UTC").toISOString()).toBe("2026-11-09T04:30:00.000Z");
    // Thursday 23:30 New York = Friday 04:30 UTC: one business day is Friday locally, Monday in UTC.
    const thu = new Date("2026-11-06T04:30:00Z");
    expect(businessDueAt(thu, 1, "America/New_York").toISOString()).toBe("2026-11-07T04:30:00.000Z");
    expect(businessDueAt(thu, 1, "UTC").toISOString()).toBe("2026-11-09T04:30:00.000Z");
  });

  it("keeps the local clock time across a daylight-saving change", () => {
    // London leaves summer time on 2026-10-25. Friday 2026-10-23 09:00 BST + 1 business day = Monday 09:00 GMT.
    const created = new Date("2026-10-23T08:00:00Z");
    expect(businessDueAt(created, 1, "Europe/London").toISOString()).toBe("2026-10-26T09:00:00.000Z");
  });
});

describe("businessHoursBetween", () => {
  it("excludes Saturdays and Sundays from elapsed time", () => {
    // Friday 12:00 → Monday 12:00 is 72 elapsed hours, 24 of them on business days.
    expect(businessHoursBetween(new Date("2026-11-06T12:00:00Z"), new Date("2026-11-09T12:00:00Z"), "UTC")).toBe(24);
    expect(businessHoursBetween(new Date("2026-11-09T08:00:00Z"), new Date("2026-11-09T11:30:00Z"), "UTC")).toBe(3.5);
  });
});

describe("deadlines", () => {
  it("defaults to 2 business days for new prospects and open-deal departures, 5 otherwise", () => {
    expect(deadlineKeyOf({ type: "person_moved", subject: { prospect: { label: "new_prospect" } } })).toBe("person_moved_new_prospect");
    expect(deadlineKeyOf({ type: "person_moved", subject: { prospect: { label: "existing_account" } } })).toBe("person_moved");
    expect(deadlineDaysFor("person_moved_new_prospect", DEFAULT_ROUTING)).toBe(2);
    expect(deadlineDaysFor("deal_contact_left", DEFAULT_ROUTING)).toBe(2);
    expect(deadlineDaysFor("title_changed", DEFAULT_ROUTING)).toBe(5);
  });

  it("uses an admin's per-type deadline over the default", () => {
    const s = parseRoutingSettings({ deadlineDays: { title_changed: 1 } }, new Set());
    expect(deadlineDaysFor("title_changed", s)).toBe(1);
    expect(deadlineDaysFor("new_target_person", s)).toBe(5);
  });
});

describe("parseRoutingSettings validation", () => {
  const known = new Set(["p1", "p2"]);
  it("rejects an unknown timezone, out-of-range deadlines and pool owners not in HubSpot", () => {
    expect(() => parseRoutingSettings({ timezone: "Mars/Olympus" }, known)).toThrow(/timezone/i);
    expect(() => parseRoutingSettings({ deadlineDays: { title_changed: 0 } }, known)).toThrow(/between 1 and 30/);
    expect(() => parseRoutingSettings({ deadlineDays: { title_changed: 2.5 } }, known)).toThrow(/whole number/);
    expect(() => parseRoutingSettings({ deadlineDays: { made_up: 2 } }, known)).toThrow(/signal type/);
    expect(() => parseRoutingSettings({ poolOwnerIds: ["p1", "zz"] }, known)).toThrow(/zz/);
  });

  it("accepts a valid configuration and de-duplicates owner lists", () => {
    const s = parseRoutingSettings({ timezone: "Europe/London", poolOwnerIds: ["p1", "p1", "p2"], emailOffOwnerIds: ["p2"], deadlineDays: { title_changed: 3 } }, known);
    expect(s).toEqual({ timezone: "Europe/London", poolOwnerIds: ["p1", "p2"], emailOffOwnerIds: ["p2"], deadlineDays: { title_changed: 3 } });
  });
});
