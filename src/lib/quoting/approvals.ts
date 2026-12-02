/**
 * Approval chains — server logic
 * on the org-scoped quoting_ tables. The pure core lives in
 * ./approval-shared so client code never imports node:crypto.
 *
 * Approver mapping: a step names users ({ approverUserId } or
 * { anyOf }) or the manager role ({ role: "manager" }, every org user at
 * manager rank or above). Chain users outside the org are dropped.
 */
import { createHash } from "crypto";
import { client } from "@/lib/db";
import { hasRole } from "@/lib/auth/roles";
import {
  canonicalPayloadString,
  checkDecisionAllowed,
  currentStep,
  type ApprovalConfig,
  type CanonicalPayloadInput,
  type ResolvedChainStep,
} from "./approval-shared";
import { dealLockKey } from "./deal-lock";
import { notifyApproved, notifyRejected, notifySubmitted } from "./notifications";

export * from "./approval-shared";

class BuildNoLongerPending extends Error {}

/** sha256 of the canonical content — the value stored as approved_content_hash. */
export function contentHash(input: CanonicalPayloadInput): string {
  return createHash("sha256").update(canonicalPayloadString(input)).digest("hex");
}

// ── Settings / chain ────────────────────────────────────────────────────────

export type RawChainStep = { approverUserId: string } | { anyOf: string[] } | { role: "manager" };

export function isRawChainStep(value: unknown): value is RawChainStep {
  if (!value || typeof value !== "object") return false;
  const step = value as Record<string, unknown>;
  if (typeof step.approverUserId === "string") return true;
  if (step.role === "manager") return true;
  if (Array.isArray(step.anyOf) && step.anyOf.every((id) => typeof id === "string")) {
    return step.anyOf.length > 0;
  }
  return false;
}

interface OrgUser {
  id: string;
  name: string | null;
  email: string;
  role: string;
}

/** A chain step resolved to concrete org user ids. Empty steps are dropped. */
export interface MaterializedStep {
  approverUserId: string | null;
  approverGroup: string[] | null;
  label: string;
}

export function materializeChain(chain: RawChainStep[], users: OrgUser[]): MaterializedStep[] {
  const byId = new Map(users.map((u) => [u.id, u]));
  const label = (id: string) => {
    const u = byId.get(id);
    return u ? u.name || u.email : "an approver";
  };
  const steps: MaterializedStep[] = [];
  for (const step of chain) {
    if ("approverUserId" in step) {
      if (byId.has(step.approverUserId)) {
        steps.push({ approverUserId: step.approverUserId, approverGroup: null, label: label(step.approverUserId) });
      }
      continue;
    }
    const ids =
      "anyOf" in step
        ? step.anyOf.filter((id) => byId.has(id))
        : users.filter((u) => hasRole(u.role, "manager")).map((u) => u.id);
    if (ids.length === 1) steps.push({ approverUserId: ids[0], approverGroup: null, label: label(ids[0]) });
    else if (ids.length > 1) steps.push({ approverUserId: null, approverGroup: ids, label: "anyOf" in step ? ids.map(label).join(" or ") : "Any manager" });
  }
  return steps;
}

async function loadOrgUsers(orgId: string): Promise<OrgUser[]> {
  return (await client.unsafe(`SELECT id, name, email, role FROM users WHERE org_id = $1`, [orgId])) as unknown as OrgUser[];
}

interface SettingsRow {
  approvalChain: unknown;
  requireApprovalAlways: boolean;
  requireApprovalOnOverride: boolean;
  approvalThresholdAmount: string | null;
  maxDiscountPercent: string | null;
}

async function loadSettings(orgId: string): Promise<SettingsRow | null> {
  const [row] = (await client.unsafe(
    `SELECT approval_chain AS "approvalChain", require_approval_always AS "requireApprovalAlways",
            require_approval_on_override AS "requireApprovalOnOverride",
            approval_threshold_amount AS "approvalThresholdAmount", max_discount_percent AS "maxDiscountPercent"
     FROM quoting_settings WHERE org_id = $1`,
    [orgId],
  )) as unknown as SettingsRow[];
  return row ?? null;
}

function rawChain(settings: SettingsRow | null): RawChainStep[] {
  return settings && Array.isArray(settings.approvalChain) ? (settings.approvalChain as unknown[]).filter(isRawChainStep) : [];
}

/** The org's approval configuration; `configured: false` (gate off) until settings exist. */
export async function loadApprovalConfig(orgId: string): Promise<ApprovalConfig> {
  const settings = await loadSettings(orgId);
  if (!settings) {
    return {
      configured: false,
      requireApprovalAlways: false,
      requireApprovalOnOverride: false,
      thresholdAmount: null,
      maxDiscountPercent: null,
      chain: [],
    };
  }
  const steps = materializeChain(rawChain(settings), await loadOrgUsers(orgId));
  const chain: ResolvedChainStep[] = steps.map((s) =>
    s.approverUserId
      ? { kind: "user", approverUserId: s.approverUserId, label: s.label }
      : { kind: "anyOf", userIds: s.approverGroup ?? [], label: s.label },
  );
  return {
    configured: true,
    requireApprovalAlways: settings.requireApprovalAlways,
    requireApprovalOnOverride: settings.requireApprovalOnOverride,
    thresholdAmount: settings.approvalThresholdAmount !== null ? Number(settings.approvalThresholdAmount) : null,
    maxDiscountPercent: settings.maxDiscountPercent !== null ? Number(settings.maxDiscountPercent) : null,
    chain,
  };
}

/** Whether a user can approve quotes in this org: named in the chain or manager rank. */
export async function isEligibleApprover(orgId: string, userId: string): Promise<boolean> {
  const users = await loadOrgUsers(orgId);
  const user = users.find((u) => u.id === userId);
  if (!user) return false;
  if (hasRole(user.role, "manager")) return true;
  return materializeChain(rawChain(await loadSettings(orgId)), users).some((s) => stepApproverIds(s).includes(userId));
}

// ── Steps and decisions ──────────────────────────────────────────────────────

export interface ApprovalStepRow {
  id: string;
  stepOrder: number;
  approverUserId: string | null;
  approverGroup: unknown;
  state: string;
  contentHash: string;
  createdAt: Date;
}

/** The approver ids a step accepts a decision from (single approver or any-of). */
export function stepApproverIds(step: { approverUserId: string | null; approverGroup: unknown }): string[] {
  if (step.approverUserId) return [step.approverUserId];
  if (Array.isArray(step.approverGroup)) return (step.approverGroup as unknown[]).filter((v): v is string => typeof v === "string");
  return [];
}

interface BuildRow {
  id: string;
  title: string | null;
  dealId: string;
  quoteId: string | null;
  createdByUserId: string | null;
  approvalState: string;
  approvedContentHash: string | null;
}

async function loadBuild(orgId: string, buildId: string): Promise<BuildRow | null> {
  const [row] = (await client.unsafe(
    `SELECT id, title, deal_id AS "dealId", quote_id AS "quoteId", created_by_user_id AS "createdByUserId",
            approval_state AS "approvalState", approved_content_hash AS "approvedContentHash"
     FROM quoting_quote_builds WHERE id = $1 AND org_id = $2`,
    [buildId, orgId],
  )) as unknown as BuildRow[];
  return row ?? null;
}

export async function loadSteps(orgId: string, buildId: string): Promise<ApprovalStepRow[]> {
  return (await client.unsafe(
    `SELECT id, step_order AS "stepOrder", approver_user_id AS "approverUserId", approver_group AS "approverGroup",
            state, content_hash AS "contentHash", created_at AS "createdAt"
     FROM quoting_approvals WHERE build_id = $1 AND org_id = $2 ORDER BY step_order`,
    [buildId, orgId],
  )) as unknown as ApprovalStepRow[];
}

/** The approval state assertExportAllowed reads, or null when the build is not in this org. */
export async function loadApprovalState(
  orgId: string,
  buildId: string,
): Promise<{ approvalState: string; approvedContentHash: string | null } | null> {
  const build = await loadBuild(orgId, buildId);
  return build ? { approvalState: build.approvalState, approvedContentHash: build.approvedContentHash } : null;
}

export function quoteTitle(build: { title: string | null; dealId: string }): string {
  return build.title?.trim() || `deal ${build.dealId}`;
}

async function userLabel(orgId: string, userId: string): Promise<string> {
  const [row] = (await client.unsafe(`SELECT name, email FROM users WHERE id = $1 AND org_id = $2`, [userId, orgId])) as unknown as Array<{ name: string | null; email: string }>;
  return row ? row.name || row.email : "A rep";
}

export type SubmitResult = { ok: true; steps: number } | { ok: false; reason: "not_found" | "no_approvers" };

/** Materializes the chain as PENDING steps against `contentHash` and notifies the approvers. */
export async function submitForApproval(args: {
  orgId: string;
  buildId: string;
  actorUserId: string;
  contentHash: string;
  /** What the approver reviews and the board shows (deal name, amount, sections), as stored at submit. */
  snapshot?: unknown;
}): Promise<SubmitResult> {
  const build = await loadBuild(args.orgId, args.buildId);
  if (!build) return { ok: false, reason: "not_found" };
  const steps = materializeChain(rawChain(await loadSettings(args.orgId)), await loadOrgUsers(args.orgId));
  if (steps.length === 0) return { ok: false, reason: "no_approvers" };

  await client.begin(async (tx) => {
    await tx.unsafe(`DELETE FROM quoting_approvals WHERE build_id = $1 AND org_id = $2`, [args.buildId, args.orgId]);
    for (const [i, step] of steps.entries()) {
      await tx.unsafe(
        `INSERT INTO quoting_approvals (org_id, build_id, step_order, approver_user_id, approver_group, content_hash)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
        [args.orgId, args.buildId, i, step.approverUserId, step.approverGroup ? JSON.stringify(step.approverGroup) : null, args.contentHash],
      );
    }
    await tx.unsafe(
      `UPDATE quoting_quote_builds SET approval_state = 'PENDING_APPROVAL', approved_content_hash = NULL, approved_snapshot = $3::jsonb, updated_at = now()
       WHERE id = $1 AND org_id = $2`,
      [args.buildId, args.orgId, args.snapshot === undefined ? null : JSON.stringify(args.snapshot)],
    );
  });

  await notifySubmitted({
    orgId: args.orgId,
    buildId: args.buildId,
    approverIds: steps.flatMap(stepApproverIds),
    actorUserId: args.actorUserId,
    actorLabel: await userLabel(args.orgId, args.actorUserId),
    quoteTitle: quoteTitle(build),
  });
  return { ok: true, steps: steps.length };
}

export type WithdrawResult =
  | { ok: true; previousState: "PENDING_APPROVAL" | "APPROVED"; dealId: string }
  | { ok: false; reason: "not_found" | "not_withdrawable" };

/**
 * Withdraws a submitted or approved build back to Draft: its approval steps are removed
 * and the approved hash and snapshot cleared, so the quote can be edited and resubmitted. Taken under
 * the deal lock so it cannot interleave with a line push on the same deal.
 */
export async function withdrawApproval(args: { orgId: string; buildId: string }): Promise<WithdrawResult> {
  return client.begin(async (tx) => {
    const [build] = (await tx.unsafe(`SELECT deal_id AS "dealId" FROM quoting_quote_builds WHERE id = $1 AND org_id = $2`, [
      args.buildId,
      args.orgId,
    ])) as unknown as Array<{ dealId: string }>;
    if (!build) return { ok: false as const, reason: "not_found" as const };
    await tx.unsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, [dealLockKey(args.orgId, build.dealId)]);
    const [current] = (await tx.unsafe(`SELECT approval_state AS "state" FROM quoting_quote_builds WHERE id = $1 AND org_id = $2 FOR UPDATE`, [
      args.buildId,
      args.orgId,
    ])) as unknown as Array<{ state: string }>;
    if (current?.state !== "PENDING_APPROVAL" && current?.state !== "APPROVED") return { ok: false as const, reason: "not_withdrawable" as const };
    await tx.unsafe(`DELETE FROM quoting_approvals WHERE build_id = $1 AND org_id = $2`, [args.buildId, args.orgId]);
    await tx.unsafe(
      `UPDATE quoting_quote_builds SET approval_state = 'DRAFT', approved_content_hash = NULL, approved_snapshot = NULL, updated_at = now()
       WHERE id = $1 AND org_id = $2`,
      [args.buildId, args.orgId],
    );
    return { ok: true as const, previousState: current.state, dealId: build.dealId };
  });
}

export type DecideResult =
  | { ok: true; approvalState: "PENDING_APPROVAL" | "APPROVED" | "REJECTED"; selfApproved: boolean }
  | {
      ok: false;
      reason:
        | "not_found"
        | "not_pending"
        | "content_changed_since_submit"
        | "not_an_approver"
        | "self_approval_not_allowed"
        | "reason_required"
        | "unknown_section"
        | "already_decided";
    };

/** Decides the current step. Steps are decided strictly in chain order. */
export async function decideApproval(args: {
  orgId: string;
  buildId: string;
  actorUserId: string;
  actorRole: string | null | undefined;
  decision: "approve" | "reject";
  reason?: string;
  contentHash: string;
  allowSelfApproval?: boolean;
  /** A section of the reviewed quote the decision points at; refused unless it is one of sectionNames. */
  sectionAnchor?: string;
  sectionNames?: string[];
}): Promise<DecideResult> {
  const build = await loadBuild(args.orgId, args.buildId);
  if (!build) return { ok: false, reason: "not_found" };
  if (build.approvalState !== "PENDING_APPROVAL") return { ok: false, reason: "not_pending" };
  const steps = await loadSteps(args.orgId, args.buildId);
  const step = currentStep(steps);
  if (!step) return { ok: false, reason: "not_pending" };
  if (step.contentHash !== args.contentHash) return { ok: false, reason: "content_changed_since_submit" };

  const check = checkDecisionAllowed({
    actorUserId: args.actorUserId,
    actorRole: args.actorRole,
    ownerUserId: build.createdByUserId,
    step: { approverIds: stepApproverIds(step) },
    allowSelfApproval: args.allowSelfApproval,
  });
  if (!check.allowed) return { ok: false, reason: check.reason };
  const reason = args.reason?.trim() || null;
  if (args.decision === "reject" && !reason) return { ok: false, reason: "reason_required" };
  const anchor = args.sectionAnchor?.trim() || null;
  if (anchor && !(args.sectionNames ?? []).includes(anchor)) return { ok: false, reason: "unknown_section" };

  const approve = args.decision === "approve";
  const remaining = steps.filter((s) => s.state === "PENDING" && s.id !== step.id).length;
  const nextState = !approve ? "REJECTED" : remaining === 0 ? "APPROVED" : "PENDING_APPROVAL";

  const claimed = await client.begin(async (tx) => {
    const rows = await tx.unsafe(
      `UPDATE quoting_approvals SET state = $1, reason = $2, self_approved = $3, decided_by_user_id = $4, section_anchor = $7, decided_at = now(), updated_at = now()
       WHERE id = $5 AND org_id = $6 AND state = 'PENDING' RETURNING id`,
      [approve ? "APPROVED" : "REJECTED", reason, check.selfApproved, args.actorUserId, step.id, args.orgId, anchor],
    );
    if (rows.length === 0) return false;
    if (!approve) {
      await tx.unsafe(
        `UPDATE quoting_approvals SET state = 'SKIPPED', updated_at = now() WHERE build_id = $1 AND org_id = $2 AND state = 'PENDING'`,
        [args.buildId, args.orgId],
      );
    }
    const builds = await tx.unsafe(
      `UPDATE quoting_quote_builds SET approval_state = $1, approved_content_hash = $2, updated_at = now()
       WHERE id = $3 AND org_id = $4 AND approval_state = 'PENDING_APPROVAL' RETURNING id`,
      [nextState, nextState === "APPROVED" ? args.contentHash : null, args.buildId, args.orgId],
    );
    // The build left PENDING_APPROVAL (withdrawn, edited, decided) after we read it: roll back the step claim.
    if (builds.length === 0) throw new BuildNoLongerPending();
    return true;
  }).catch((err) => {
    if (err instanceof BuildNoLongerPending) return false;
    throw err;
  });
  if (!claimed) return { ok: false, reason: "already_decided" };

  const title = quoteTitle(build);
  if (nextState === "APPROVED") {
    await notifyApproved({ orgId: args.orgId, buildId: args.buildId, dealId: build.dealId, quoteId: build.quoteId, ownerUserId: build.createdByUserId, actorUserId: args.actorUserId, quoteTitle: title });
  } else if (nextState === "REJECTED") {
    await notifyRejected({ orgId: args.orgId, buildId: args.buildId, dealId: build.dealId, quoteId: build.quoteId, ownerUserId: build.createdByUserId, actorUserId: args.actorUserId, quoteTitle: title, reason: reason ?? "" });
  }
  return { ok: true, approvalState: nextState, selfApproved: check.selfApproved };
}
