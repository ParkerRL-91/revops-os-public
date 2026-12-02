/**
 * Approval and access settings validation on
 * quoting_settings. Eligible approvers are the org's managers and admins.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { quotingSettings } from "@/lib/db/quoting-schema";
import { isAccessMode, type AccessMode } from "./access";
import { isRawChainStep, type RawChainStep } from "./approvals";
import type { QuotingSettings } from "./content";

export type FieldErrors = Record<string, string[]>;

function pushError(errors: FieldErrors, field: string, message: string) {
  (errors[field] ??= []).push(message);
}

const STALE_HOURS_MIN = 1;
const STALE_HOURS_MAX = 720;
const STALE_HOURS_DEFAULT = 48;

export interface EligibleApprover {
  id: string;
  name: string;
  email: string;
  role: string;
}

export async function listEligibleApprovers(orgId: string): Promise<EligibleApprover[]> {
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email, role: users.role })
    .from(users)
    .where(and(eq(users.orgId, orgId), inArray(users.role, ["manager", "admin"])))
    .orderBy(asc(users.name));
  return rows.map((r) => ({ id: r.id, name: r.name || r.email, email: r.email, role: r.role }));
}

export async function settingsConfigured(orgId: string): Promise<boolean> {
  const rows = await db.select({ id: quotingSettings.id }).from(quotingSettings).where(eq(quotingSettings.orgId, orgId));
  return rows.length > 0;
}

export interface NormalizedSettings {
  approvalThresholdAmount: number | null;
  requireApprovalOnOverride: boolean;
  requireApprovalAlways: boolean;
  staleApprovalHours: number;
  styleLocked: boolean;
  accessMode: AccessMode | undefined;
  chain: RawChainStep[];
}

export function validateSettingsInput(
  body: unknown,
  eligibleUserIds: Set<string>
): { value?: NormalizedSettings; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const input = (body ?? {}) as Record<string, unknown>;

  let approvalThresholdAmount: number | null = null;
  const rawThreshold = input.approvalThresholdAmount;
  if (rawThreshold !== undefined && rawThreshold !== null && rawThreshold !== "") {
    const num = typeof rawThreshold === "number" ? rawThreshold : Number(rawThreshold);
    if (!Number.isFinite(num) || num < 0) {
      pushError(errors, "approvalThresholdAmount", "Enter a threshold amount of zero or more.");
    } else {
      approvalThresholdAmount = num;
    }
  }

  const requireApprovalOnOverride =
    input.requireApprovalOnOverride === undefined ? true : Boolean(input.requireApprovalOnOverride);
  const requireApprovalAlways = Boolean(input.requireApprovalAlways);
  const styleLocked = Boolean(input.styleLocked);

  let accessMode: AccessMode | undefined;
  if (input.accessMode !== undefined) {
    if (!isAccessMode(input.accessMode)) pushError(errors, "accessMode", "Choose a valid access mode.");
    else accessMode = input.accessMode;
  }

  let staleApprovalHours = STALE_HOURS_DEFAULT;
  const rawStale = input.staleApprovalHours;
  if (rawStale !== undefined && rawStale !== null && rawStale !== "") {
    const num = typeof rawStale === "number" ? rawStale : Number(rawStale);
    if (!Number.isInteger(num) || num < STALE_HOURS_MIN || num > STALE_HOURS_MAX) {
      pushError(errors, "staleApprovalHours", `Enter a whole number of hours between ${STALE_HOURS_MIN} and ${STALE_HOURS_MAX}.`);
    } else {
      staleApprovalHours = num;
    }
  }

  const chain: RawChainStep[] = [];
  const rawChain = Array.isArray(input.chain) ? input.chain : [];
  rawChain.forEach((rawStep, i) => {
    const step = (rawStep ?? {}) as Record<string, unknown>;
    if (!isRawChainStep(step)) {
      pushError(errors, "chain", `Step ${i + 1} must name a single approver, an any-of group or the manager role.`);
      return;
    }
    if ("role" in step) {
      chain.push({ role: "manager" });
    } else if ("approverUserId" in step) {
      if (!eligibleUserIds.has(step.approverUserId)) {
        pushError(errors, "chain", `Step ${i + 1} references a user who is not an approver or admin of this organization.`);
        return;
      }
      chain.push({ approverUserId: step.approverUserId });
    } else {
      if (step.anyOf.some((id) => !eligibleUserIds.has(id))) {
        pushError(errors, "chain", `Step ${i + 1} includes a user who is not an approver or admin of this organization.`);
        return;
      }
      chain.push({ anyOf: step.anyOf });
    }
  });

  if (Object.keys(errors).length) return { errors };
  return {
    value: { approvalThresholdAmount, requireApprovalOnOverride, requireApprovalAlways, staleApprovalHours, styleLocked, accessMode, chain },
    errors,
  };
}

/** Wire shape of the settings page: `configured` is false until an admin has saved a row. */
export function toSettingsResponse(settings: QuotingSettings, configured: boolean) {
  return {
    configured,
    approvalThresholdAmount: settings.approvalThresholdAmount !== null ? Number(settings.approvalThresholdAmount) : null,
    requireApprovalOnOverride: settings.requireApprovalOnOverride,
    requireApprovalAlways: settings.requireApprovalAlways,
    staleApprovalHours: settings.staleApprovalHours,
    styleLocked: settings.styleLocked,
    accessMode: settings.accessMode,
    chain: (Array.isArray(settings.approvalChain) ? settings.approvalChain : []) as RawChainStep[],
  };
}
