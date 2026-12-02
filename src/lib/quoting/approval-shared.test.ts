import { describe, it, expect } from "vitest";
import {
  assertExportAllowed,
  canonicalPayloadString,
  checkDecisionAllowed,
  currentStep,
  evaluateDiscountThresholdTrigger,
  evaluatePriceOverrideTrigger,
  evaluateTriggers,
  isApprovalStale,
  isRecentlyExpired,
  sectionBaseSelected,
} from "./approval-shared";

// ── Approval triggers and chains ──────────────────────────────────────────────

describe("evaluateTriggers", () => {
  const base = {
    configured: true,
    requireApprovalAlways: false,
    requireApprovalOnOverride: true,
    thresholdAmount: null,
    chain: [{ kind: "user" as const, approverUserId: "appr1", label: "Alice Approver" }],
  };
  it("is off entirely when not configured", () => {
    expect(evaluateTriggers({ ...base, configured: false, requireApprovalAlways: true }, { amount: 9e9, hasOverride: true }).required).toBe(false);
  });
  it("is off when nobody can approve, whatever the policy says", () => {
    const noApprovers = { ...base, chain: [], requireApprovalAlways: true, thresholdAmount: 10 };
    expect(evaluateTriggers(noApprovers, { amount: 9e9, hasOverride: true }).required).toBe(false);
    expect(evaluateTriggers({ ...noApprovers, hasApprovers: true }, { amount: 9e9, hasOverride: true }).required).toBe(true);
  });
  it("fires on requireApprovalAlways", () => {
    expect(evaluateTriggers({ ...base, requireApprovalAlways: true }, { amount: 0, hasOverride: false }).required).toBe(true);
  });
  it("fires over the threshold only", () => {
    expect(evaluateTriggers({ ...base, thresholdAmount: 100 }, { amount: 101, hasOverride: false }).required).toBe(true);
    expect(evaluateTriggers({ ...base, thresholdAmount: 100 }, { amount: 100, hasOverride: false }).required).toBe(false);
  });
  it("fires on override when enabled", () => {
    expect(evaluateTriggers(base, { amount: 0, hasOverride: true }).required).toBe(true);
    expect(evaluateTriggers({ ...base, requireApprovalOnOverride: false }, { amount: 0, hasOverride: true }).required).toBe(false);
  });
});

describe("canonicalPayloadString covers what is being sold", () => {
  const base = {
    sections: [{ sectionId: "contract-term", name: "Contract term", html: "<p>x</p>" }],
    title: "Quote",
    validUntil: "2027-01-31",
    templateId: "t1",
    templateVersion: 3,
  };
  const lineItems = [
    { id: "li1", sku: "A", name: "Platform", quantity: 1, amount: 42000 },
    { id: "li2", sku: "B", name: "Services", quantity: 1, amount: 5000 },
  ];

  it("changes when a line item's amount changes", () => {
    const approved = canonicalPayloadString({ ...base, lineItems });
    const repriced = canonicalPayloadString({
      ...base,
      lineItems: [{ ...lineItems[0], amount: 420000 }, lineItems[1]],
    });
    expect(repriced).not.toBe(approved);
  });

  it("changes when a line item is added or removed", () => {
    const approved = canonicalPayloadString({ ...base, lineItems });
    expect(canonicalPayloadString({ ...base, lineItems: [lineItems[0]] })).not.toBe(approved);
    expect(
      canonicalPayloadString({
        ...base,
        lineItems: [...lineItems, { id: "li3", sku: "C", name: "Extra", quantity: 2, amount: 100 }],
      }),
    ).not.toBe(approved);
  });

  it("changes when a line item's unit price changes but its amount does not", () => {
    const approved = canonicalPayloadString({ ...base, lineItems: lineItems.map((li) => ({ ...li, price: li.amount })) });
    const repriced = canonicalPayloadString({
      ...base,
      lineItems: [{ ...lineItems[0], price: 21000 }, { ...lineItems[1], price: lineItems[1].amount }],
    });
    expect(repriced).not.toBe(approved);
  });

  it("changes when a line item's billing frequency changes", () => {
    const monthly = canonicalPayloadString({ ...base, lineItems: [{ ...lineItems[0], recurringBillingPeriod: "monthly" }] });
    const annual = canonicalPayloadString({ ...base, lineItems: [{ ...lineItems[0], recurringBillingPeriod: "annually" }] });
    expect(annual).not.toBe(monthly);
  });

  it.each(["currency", "preparedFor", "quoteDate", "repName", "deal.po_number"])(
    "changes when the rendered header field %s changes",
    (key) => {
      const header = { currency: "USD", preparedFor: "Acme", quoteDate: "2026-11-01", repName: "Pat", "deal.po_number": "PO-1" };
      const approved = canonicalPayloadString({ ...base, lineItems, header });
      const changed = canonicalPayloadString({ ...base, lineItems, header: { ...header, [key]: "other" } });
      expect(changed).not.toBe(approved);
    },
  );

  it("is stable against header key order and price formatting", () => {
    const a = canonicalPayloadString({ ...base, lineItems: [{ ...lineItems[0], price: 42000 }], header: { currency: "USD", preparedFor: "Acme" } });
    const b = canonicalPayloadString({ ...base, lineItems: [{ ...lineItems[0], price: "42000.00" }], header: { preparedFor: "Acme", currency: "USD" } });
    expect(b).toBe(a);
  });

  it("is stable against HubSpot's ordering and number formatting", () => {
    const approved = canonicalPayloadString({ ...base, lineItems });
    const reordered = canonicalPayloadString({
      ...base,
      lineItems: [
        { id: "li2", sku: "B", name: "Services", quantity: "1", amount: "5000.00" },
        { id: "li1", sku: "A", name: "Platform", quantity: "1.0", amount: "42000" },
      ],
    });
    expect(reordered).toBe(approved);
  });
});

describe("sectionBaseSelected", () => {
  const ruleOff = { matched: false, hasRule: true };
  const ruleOn = { matched: true, hasRule: true };
  const noRuleOff = { matched: false, hasRule: false };

  it("follows the rule result when the section has a rule", () => {
    expect(sectionBaseSelected(ruleOn, undefined)).toBe(true);
    expect(sectionBaseSelected(ruleOff, undefined)).toBe(false);
    expect(sectionBaseSelected(ruleOff, { defaultOn: true })).toBe(false);
  });

  it("takes the template defaultOn for a rule-less section", () => {
    expect(sectionBaseSelected(noRuleOff, { defaultOn: true })).toBe(true);
    expect(sectionBaseSelected(noRuleOff, { defaultOn: false })).toBe(false);
    expect(sectionBaseSelected(noRuleOff, { defaultOn: null })).toBe(false);
    expect(sectionBaseSelected(noRuleOff, undefined)).toBe(false);
  });

  it("treats a mandatory section as always included", () => {
    expect(sectionBaseSelected(ruleOff, { mandatory: true })).toBe(true);
    expect(sectionBaseSelected(ruleOff, undefined, true)).toBe(true);
    expect(sectionBaseSelected(undefined, { mandatory: true })).toBe(true);
  });

  it("is false for a section that is not in the library at all", () => {
    expect(sectionBaseSelected(undefined, undefined)).toBe(false);
  });
});

// ── Discount-threshold approval ───────────────────────────────────────────────

const config = (maxDiscountPercent: number | null) => ({
  configured: true,
  requireApprovalAlways: false,
  requireApprovalOnOverride: true,
  thresholdAmount: null,
  maxDiscountPercent,
  chain: [],
});

describe("evaluateDiscountThresholdTrigger", () => {
  it("does not fire below the threshold", () => {
    expect(evaluateDiscountThresholdTrigger(config(20), { totalDiscountPercent: 15 }).required).toBe(false);
  });
  it("does not fire exactly AT the threshold (documents the `>` choice)", () => {
    expect(evaluateDiscountThresholdTrigger(config(20), { totalDiscountPercent: 20 }).required).toBe(false);
  });
  it("fires above the threshold with the total-discount reason", () => {
    const result = evaluateDiscountThresholdTrigger(config(20), { totalDiscountPercent: 25.7 });
    expect(result.required).toBe(true);
    expect(result.reasons[0]).toBe("total discount 25.7% > 20% threshold");
  });
  it("is inactive when maxDiscountPercent is null", () => {
    expect(evaluateDiscountThresholdTrigger(config(null), { totalDiscountPercent: 90 }).required).toBe(false);
  });
  it("is inactive when approvals are not configured", () => {
    expect(
      evaluateDiscountThresholdTrigger({ configured: false, maxDiscountPercent: 5 }, { totalDiscountPercent: 90 })
        .required,
    ).toBe(false);
  });
});

describe("evaluatePriceOverrideTrigger (regression)", () => {
  it("still fires on a pinned price with the delta vs the engine price", () => {
    const result = evaluatePriceOverrideTrigger(
      { configured: true, requireApprovalOnOverride: true },
      { enginePrice: 200, overridePrice: 65, currency: "usd" },
    );
    expect(result.required).toBe(true);
    expect(result.reasons[0]).toContain("USD 65.00");
    expect(result.reasons[0]).toContain("-135.00");
  });
});

// ── Additional cases ────────────────────────────────────────────────────────

describe("assertExportAllowed (content-hash lock)", () => {
  const approved = { approvalState: "APPROVED", approvedContentHash: "a".repeat(64) };

  it("allows export when the content hash matches the approved hash", () => {
    expect(assertExportAllowed({ contentHash: "a".repeat(64), approvalRequired: true }, approved)).toEqual({ allowed: true });
  });
  it("blocks export when content changed after approval", () => {
    const result = assertExportAllowed({ contentHash: "b".repeat(64), approvalRequired: true }, approved);
    expect(result).toMatchObject({ allowed: false, reason: "content_changed_after_approval" });
  });
  it("blocks export of a quote that needs approval but has none", () => {
    expect(assertExportAllowed({ contentHash: "a".repeat(64), approvalRequired: true }, null)).toMatchObject({ allowed: false, reason: "approval_required" });
    expect(
      assertExportAllowed({ contentHash: "a".repeat(64), approvalRequired: true }, { approvalState: "PENDING_APPROVAL", approvedContentHash: null }),
    ).toMatchObject({ allowed: false, reason: "approval_pending" });
    expect(
      assertExportAllowed({ contentHash: "a".repeat(64), approvalRequired: true }, { approvalState: "REJECTED", approvedContentHash: null }),
    ).toMatchObject({ allowed: false, reason: "approval_rejected" });
  });
  it("still enforces the lock on an approved quote whose triggers no longer fire", () => {
    expect(assertExportAllowed({ contentHash: "c".repeat(64), approvalRequired: false }, approved)).toMatchObject({ allowed: false, reason: "content_changed_after_approval" });
  });
  it("allows export of a quote that never needed approval", () => {
    expect(assertExportAllowed({ contentHash: "c".repeat(64), approvalRequired: false }, null)).toEqual({ allowed: true });
  });
});

describe("checkDecisionAllowed (self-approval rules)", () => {
  const step = { approverIds: ["mgr1", "owner1"] };
  it("lets a named approver decide and flags the owner's own decision as self-approved", () => {
    expect(checkDecisionAllowed({ actorUserId: "mgr1", actorRole: "manager", ownerUserId: "owner1", step })).toEqual({ allowed: true, selfApproved: false });
    expect(checkDecisionAllowed({ actorUserId: "owner1", actorRole: "manager", ownerUserId: "owner1", step })).toEqual({ allowed: true, selfApproved: true });
  });
  it("refuses self-approval when the setting disallows it", () => {
    expect(checkDecisionAllowed({ actorUserId: "owner1", actorRole: "manager", ownerUserId: "owner1", step, allowSelfApproval: false })).toMatchObject({ allowed: false, reason: "self_approval_not_allowed" });
  });
  it("refuses a rep who is not an approver on the step", () => {
    expect(checkDecisionAllowed({ actorUserId: "rep1", actorRole: "viewer", ownerUserId: "rep1", step })).toMatchObject({ allowed: false, reason: "not_an_approver" });
  });
  it("lets a manager author decide their own quote off the step, flagged", () => {
    expect(checkDecisionAllowed({ actorUserId: "mgr9", actorRole: "manager", ownerUserId: "mgr9", step })).toEqual({ allowed: true, selfApproved: true });
    expect(checkDecisionAllowed({ actorUserId: "mgr9", actorRole: "manager", ownerUserId: "owner1", step })).toMatchObject({ allowed: false, reason: "not_an_approver" });
    expect(checkDecisionAllowed({ actorUserId: "mgr9", actorRole: "manager", ownerUserId: "mgr9", step, allowSelfApproval: false })).toMatchObject({ allowed: false, reason: "self_approval_not_allowed" });
  });
  it("lets an admin decide any step", () => {
    expect(checkDecisionAllowed({ actorUserId: "adm", actorRole: "admin", ownerUserId: "owner1", step })).toEqual({ allowed: true, selfApproved: false });
  });
});

describe("currentStep (chain order)", () => {
  it("returns the lowest-order pending step regardless of row order", () => {
    const steps = [
      { stepOrder: 2, state: "PENDING" },
      { stepOrder: 0, state: "APPROVED" },
      { stepOrder: 1, state: "PENDING" },
    ];
    expect(currentStep(steps)?.stepOrder).toBe(1);
    expect(currentStep([{ stepOrder: 0, state: "APPROVED" }])).toBeNull();
  });
});

describe("stale approval and expiry detection", () => {
  const now = new Date("2026-11-08T12:00:00Z");
  it("flags a step waiting longer than the stale threshold", () => {
    expect(isApprovalStale(new Date("2026-11-06T11:00:00Z"), now, 48)).toBe(true);
    expect(isApprovalStale(new Date("2026-11-06T13:00:00Z"), now, 48)).toBe(false);
  });
  it("flags a quote that expired within the last 30 days only", () => {
    expect(isRecentlyExpired("2026-11-01", now)).toBe(true);
    expect(isRecentlyExpired("2026-12-01", now)).toBe(false);
    expect(isRecentlyExpired("2026-09-01", now)).toBe(false);
    expect(isRecentlyExpired(null, now)).toBe(false);
  });
});
