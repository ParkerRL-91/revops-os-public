/**
 * Pinned price overrides. An override pins a line
 * at a negotiated price the moment it is entered (PENDING pins as well as APPROVED); reprice never
 * rewrites a pinned line. Whether it needs approval comes from the approval config.
 * Every query is org_id scoped.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { quotingPriceOverrides } from "@/lib/db/quoting-schema";
import { logAuditEvent } from "@/lib/audit";
import { assertPricingEnabled } from "./capabilities";
import { evaluatePriceOverrideTrigger, loadApprovalConfig, isEligibleApprover, type TriggerResult } from "./approvals";
import type { DealContextReader } from "./context";
import { computeDealPricing, roundMoney, type FieldErrors } from "./pricing";

export type OverrideRow = typeof quotingPriceOverrides.$inferSelect;

export interface OverrideInput {
  dealId: string;
  lineItemId: string;
  sku: string | null;
  overridePrice: number;
  currency: string;
  reason: string;
}

/** A reason is mandatory (every exception is attributable); price is finite and non-negative. */
export function validateOverrideInput(body: unknown): { value?: OverrideInput; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const input = (body ?? {}) as Record<string, unknown>;
  const push = (field: string, message: string) => {
    (errors[field] ??= []).push(message);
  };

  const dealId = typeof input.dealId === "string" ? input.dealId.trim() : "";
  if (!dealId) push("dealId", "A deal id is required.");
  const lineItemId = typeof input.lineItemId === "string" ? input.lineItemId.trim() : "";
  if (!lineItemId) push("lineItemId", "A line item id is required.");
  const sku = typeof input.sku === "string" && input.sku.trim() !== "" ? input.sku.trim() : null;

  const priceRaw = input.overridePrice;
  const overridePrice =
    typeof priceRaw === "number" ? priceRaw : typeof priceRaw === "string" && priceRaw.trim() !== "" ? Number(priceRaw) : NaN;
  if (!Number.isFinite(overridePrice) || overridePrice < 0) push("overridePrice", "Override price must be a non-negative number.");

  const currency = typeof input.currency === "string" ? input.currency.trim() : "";
  if (!/^[A-Za-z]{3}$/.test(currency)) push("currency", "A 3-letter currency code is required.");
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!reason) push("reason", "A reason is required for every override.");

  if (Object.keys(errors).length) return { errors };
  return { value: { dealId, lineItemId, sku, overridePrice: roundMoney(overridePrice), currency, reason }, errors };
}

export interface OverrideCreateResult {
  override: OverrideRow;
  approval: TriggerResult;
  enginePrice: number;
  overrideDelta: number | null;
  currencyMismatch: boolean;
}

/**
 * Creates a PENDING override and reports whether it needs approval. The engine price for the delta
 * comes from a fresh compute before the override is persisted. A line that does not exist on the
 * deal cannot be pinned.
 */
export async function createPriceOverride(args: {
  orgId: string;
  userId: string;
  reader: DealContextReader;
  input: OverrideInput;
}): Promise<OverrideCreateResult | { error: "line_item_not_on_deal" }> {
  await assertPricingEnabled(args.orgId);
  const { input: rawInput } = args;
  const input = { ...rawInput, overridePrice: roundMoney(rawInput.overridePrice) };
  const pricing = await computeDealPricing(args.orgId, args.reader, input.dealId);
  const line = pricing.lines.find((l) => String(l.lineItemId) === input.lineItemId);
  if (!line) return { error: "line_item_not_on_deal" };

  const enginePrice = line.enginePrice ?? line.computedUnitPrice;
  const currencyMismatch = input.currency.toUpperCase() !== pricing.currency.toUpperCase();
  const overrideDelta = currencyMismatch ? null : roundMoney(input.overridePrice - enginePrice);
  const approval = evaluatePriceOverrideTrigger(await loadApprovalConfig(args.orgId), {
    enginePrice,
    overridePrice: input.overridePrice,
    currency: input.currency,
    currencyMismatch,
  });

  const [override] = await db
    .insert(quotingPriceOverrides)
    .values({
      orgId: args.orgId,
      dealId: input.dealId,
      lineItemId: input.lineItemId,
      sku: input.sku,
      overridePrice: input.overridePrice.toFixed(2),
      currency: input.currency.toUpperCase(),
      reason: input.reason,
      createdByUserId: args.userId,
      status: "PENDING",
    })
    .returning();
  await logAuditEvent({
    orgId: args.orgId,
    userId: args.userId,
    action: "quoting.price_override.create",
    entityType: "quoting_price_override",
    entityId: override.id,
    changes: { overridePrice: { before: enginePrice, after: input.overridePrice }, reason: { after: input.reason } },
  });
  return { override, approval, enginePrice, overrideDelta, currencyMismatch };
}

export type DecideOverrideResult =
  | { ok: true; override: OverrideRow }
  | { ok: false; reason: "not_found" | "not_pending" | "not_an_approver" | "self_approval_not_allowed" };

/** Approve or reject a PENDING override. Reject unpins the line: the next reprice restores the engine price. */
export async function decidePriceOverride(args: {
  orgId: string;
  overrideId: string;
  actorUserId: string;
  actorRole: string | null | undefined;
  decision: "approve" | "reject";
}): Promise<DecideOverrideResult> {
  await assertPricingEnabled(args.orgId);
  const where = and(eq(quotingPriceOverrides.id, args.overrideId), eq(quotingPriceOverrides.orgId, args.orgId));
  const [existing] = await db.select().from(quotingPriceOverrides).where(where);
  if (!existing) return { ok: false, reason: "not_found" };
  if (existing.status !== "PENDING") return { ok: false, reason: "not_pending" };

  const isAdmin = args.actorRole === "admin";
  if (!isAdmin && !(await isEligibleApprover(args.orgId, args.actorUserId))) return { ok: false, reason: "not_an_approver" };
  if (!isAdmin && existing.createdByUserId === args.actorUserId) return { ok: false, reason: "self_approval_not_allowed" };

  const [override] = await db
    .update(quotingPriceOverrides)
    .set({ status: args.decision === "approve" ? "APPROVED" : "REJECTED", resolvedAt: new Date() })
    .where(and(where, eq(quotingPriceOverrides.status, "PENDING")))
    .returning();
  if (!override) return { ok: false, reason: "not_pending" };
  await logAuditEvent({
    orgId: args.orgId,
    userId: args.actorUserId,
    action: `quoting.price_override.${args.decision}`,
    entityType: "quoting_price_override",
    entityId: override.id,
  });
  return { ok: true, override };
}

/** Expires every still-pinning override on a deal (called when the deal closes). Returns the count expired. */
export async function expireOverridesForDeal(orgId: string, dealId: string): Promise<number> {
  const rows = await db
    .update(quotingPriceOverrides)
    .set({ status: "EXPIRED", resolvedAt: new Date() })
    .where(
      and(
        eq(quotingPriceOverrides.orgId, orgId),
        eq(quotingPriceOverrides.dealId, dealId),
        inArray(quotingPriceOverrides.status, ["PENDING", "APPROVED"])
      )
    )
    .returning({ id: quotingPriceOverrides.id });
  return rows.length;
}
