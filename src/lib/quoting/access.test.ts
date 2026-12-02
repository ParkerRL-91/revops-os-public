/**
 * The access-mode matrix for the pure
 * deal-owner helpers. loadAccessContext reads Postgres here, so its cases live in
 * service.db.test.ts against real rows instead of a mocked Prisma.
 */
import { describe, it, expect } from "vitest";
import {
  canViewDeal,
  canViewQuote,
  canEditQuote,
  canViewBuild,
  quoteViewWhere,
  type AccessContext,
} from "./access";

function ctxOf(partial: Partial<AccessContext>): AccessContext {
  return {
    mode: "OPEN",
    userId: "u-rep",
    role: "REP",
    hubspotOwnerId: null,
    visibleOwnerIds: null,
    ...partial,
  };
}

const step = (userId: string) => ({
  id: "s1",
  stepOrder: 0,
  approverUserId: userId,
  approverGroup: null,
  state: "PENDING" as const,
});

describe("canViewDeal", () => {
  it("unrestricted context sees every deal, even ownerless ones", () => {
    const ctx = ctxOf({ visibleOwnerIds: null });
    expect(canViewDeal(ctx, "hs-9")).toBe(true);
    expect(canViewDeal(ctx, null)).toBe(true);
  });

  it("restricted context sees only mapped owners; ownerless deals are hidden", () => {
    const ctx = ctxOf({ mode: "DEAL_OWNERSHIP", visibleOwnerIds: ["hs-1"] });
    expect(canViewDeal(ctx, "hs-1")).toBe(true);
    expect(canViewDeal(ctx, "hs-2")).toBe(false);
    expect(canViewDeal(ctx, null)).toBe(false);
  });

  it("unmapped user (empty owner list) sees nothing", () => {
    expect(canViewDeal(ctxOf({ mode: "DEAL_OWNERSHIP", visibleOwnerIds: [] }), "hs-1")).toBe(false);
  });
});

describe("quoteViewWhere", () => {
  it("is empty (no filter) in unrestricted contexts", () => {
    expect(quoteViewWhere(ctxOf({ mode: "OPEN" }))).toEqual({});
    expect(quoteViewWhere(ctxOf({ mode: "QUOTE_OWNERSHIP" }))).toEqual({});
    expect(quoteViewWhere(ctxOf({ mode: "TEAMS", role: "ADMIN" }))).toEqual({});
  });

  it("filters by dealOwnerId in restricted contexts", () => {
    const ctx = ctxOf({ mode: "DEAL_OWNERSHIP", visibleOwnerIds: ["hs-1", "hs-2"] });
    expect(quoteViewWhere(ctx)).toEqual({ dealOwnerId: { in: ["hs-1", "hs-2"] } });
  });
});

describe("canViewQuote / canEditQuote (deal-owner-based)", () => {
  it("OPEN: everyone sees and edits every quote regardless of owner", () => {
    const ctx = ctxOf({ mode: "OPEN" });
    expect(canViewQuote(ctx, { dealOwnerId: "hs-9" })).toBe(true);
    expect(canEditQuote(ctx, { createdByUserId: "someone", dealOwnerId: "hs-9" })).toBe(true);
  });

  it("QUOTE_OWNERSHIP: everyone views; only the creator edits", () => {
    const ctx = ctxOf({ mode: "QUOTE_OWNERSHIP" });
    expect(canViewQuote(ctx, { dealOwnerId: "hs-9" })).toBe(true);
    expect(canEditQuote(ctx, { createdByUserId: "u-rep", dealOwnerId: "hs-9" })).toBe(true);
    expect(canEditQuote(ctx, { createdByUserId: "u-other", dealOwnerId: "hs-9" })).toBe(false);
  });

  it("DEAL_OWNERSHIP: view AND edit follow the deal owner, not the creator", () => {
    const ctx = ctxOf({ mode: "DEAL_OWNERSHIP", visibleOwnerIds: ["hs-1"] });
    // A quote someone ELSE created on MY deal: I can see and edit it.
    expect(canViewQuote(ctx, { dealOwnerId: "hs-1" })).toBe(true);
    expect(canEditQuote(ctx, { createdByUserId: "u-other", dealOwnerId: "hs-1" })).toBe(true);
    // A quote on a deal I don't own: hidden even if I created it.
    expect(canViewQuote(ctx, { dealOwnerId: "hs-2" })).toBe(false);
    expect(canEditQuote(ctx, { createdByUserId: "u-rep", dealOwnerId: "hs-2" })).toBe(false);
  });

  it("TEAMS: a teammate's deal is viewable and editable", () => {
    const ctx = ctxOf({ mode: "TEAMS", visibleOwnerIds: ["hs-1", "hs-2"] });
    expect(canEditQuote(ctx, { createdByUserId: "u-mate", dealOwnerId: "hs-2" })).toBe(true);
    expect(canEditQuote(ctx, { createdByUserId: "u-x", dealOwnerId: "hs-9" })).toBe(false);
  });

  it("legacy/ownerless rows are admin-only in restricted modes", () => {
    const rep = ctxOf({ mode: "DEAL_OWNERSHIP", visibleOwnerIds: ["hs-1"] });
    expect(canViewQuote(rep, { dealOwnerId: null })).toBe(false);
    expect(canEditQuote(rep, { createdByUserId: "u-rep", dealOwnerId: null })).toBe(false);
    const admin = ctxOf({ mode: "DEAL_OWNERSHIP", role: "ADMIN" });
    expect(canViewQuote(admin, { dealOwnerId: null })).toBe(true);
    expect(canEditQuote(admin, { createdByUserId: null, dealOwnerId: null })).toBe(true);
  });
});

describe("canViewBuild", () => {
  it("visible when the deal is visible", () => {
    const ctx = ctxOf({ mode: "DEAL_OWNERSHIP", visibleOwnerIds: ["hs-1"] });
    expect(canViewBuild(ctx, { dealOwnerId: "hs-1", approvals: [] })).toBe(true);
  });

  it("visible to an approver named in the chain even when the deal is not visible", () => {
    const ctx = ctxOf({ mode: "DEAL_OWNERSHIP", visibleOwnerIds: ["hs-1"] });
    expect(canViewBuild(ctx, { dealOwnerId: "hs-9", approvals: [step("u-rep")] })).toBe(true);
  });

  it("hidden to a non-owner, non-approver in a restricted mode", () => {
    const ctx = ctxOf({ mode: "DEAL_OWNERSHIP", visibleOwnerIds: ["hs-1"] });
    expect(canViewBuild(ctx, { dealOwnerId: "hs-9", approvals: [step("someone-else")] })).toBe(false);
  });

  it("always visible in unrestricted modes and to admins", () => {
    expect(canViewBuild(ctxOf({ mode: "OPEN" }), { dealOwnerId: "hs-9", approvals: [] })).toBe(true);
    expect(
      canViewBuild(ctxOf({ mode: "TEAMS", role: "ADMIN" }), { dealOwnerId: "hs-9", approvals: [] }),
    ).toBe(true);
  });
});
