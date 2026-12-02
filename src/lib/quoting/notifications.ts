/**
 * Quoting notifications.
 *
 * Delivery goes through the notifications engine: each alert is one notification_events
 * row addressed to its recipients (details.recipientUserIds), dispatched by
 * dispatchNotificationEvents into the notifications table the bell reads, and to
 * email/Slack per user preferences. There is no second delivery path.
 *
 * Idempotency: quoting_notification_log is keyed by (user, build, type). Approval
 * events refresh the key so a resubmit re-notifies; computed alerts (stale
 * approval, expiry) insert-or-skip, so each fires once per build however often
 * the feed is polled. Writers are best-effort: a notification failure never
 * fails the approval it describes.
 */
import { client } from "@/lib/db";
import { dispatchNotificationEvents } from "@/lib/notifications/dispatcher";
import { builderEntityId } from "./notification-links";
import { currentStep, isApprovalStale, isRecentlyExpired } from "./approval-shared";

export type QuotingEventType =
  | "quote_submitted"
  | "quote_approved"
  | "quote_rejected"
  | "quote_stale_approval"
  | "quote_expired";

const LOG_TYPE: Record<QuotingEventType, string> = {
  quote_submitted: "SUBMITTED",
  quote_approved: "APPROVED",
  quote_rejected: "REJECTED",
  quote_stale_approval: "STALE_APPROVAL",
  quote_expired: "QUOTE_EXPIRED",
};

const SEVERITY: Record<QuotingEventType, "info" | "warning"> = {
  quote_submitted: "info",
  quote_approved: "info",
  quote_rejected: "warning",
  quote_stale_approval: "warning",
  quote_expired: "warning",
};

async function emit(args: {
  orgId: string;
  type: QuotingEventType;
  buildId: string;
  /** The notification entity id when it is not the build id (see notification-links.ts). */
  entityId?: string;
  details?: Record<string, unknown>;
  userIds: string[];
  title: string;
  message: string;
  refresh: boolean;
}): Promise<void> {
  const recipients: string[] = [];
  for (const userId of new Set(args.userIds)) {
    const rows = await client.unsafe(
      `INSERT INTO quoting_notification_log (org_id, user_id, build_id, type)
       SELECT $1, u.id, $3, $4 FROM users u WHERE u.id = $2 AND u.org_id = $1
       ON CONFLICT (user_id, build_id, type) DO ${args.refresh ? "UPDATE SET sent_at = now()" : "NOTHING"}
       RETURNING user_id`,
      [args.orgId, userId, args.buildId, LOG_TYPE[args.type]],
    );
    if (rows.length > 0) recipients.push(userId);
  }
  if (recipients.length === 0) return;
  await client.unsafe(
    `INSERT INTO notification_events (org_id, event_type, severity, entity_type, entity_id, title, details)
     VALUES ($1, $2, $3, 'quotes', $4, $5, $6::jsonb)`,
    [args.orgId, args.type, SEVERITY[args.type], args.entityId ?? args.buildId, args.title, JSON.stringify({ ...args.details, recipientUserIds: recipients, message: args.message, buildId: args.buildId })],
  );
  await dispatchNotificationEvents(args.orgId);
}

async function bestEffort(label: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    console.error(`[quoting notifications] ${label} failed`, err);
  }
}

// ── Writers (approval events) ─────────────────────────────────────────────────

/** Notify every distinct step approver — except the acting submitter — on submit. */
export function notifySubmitted(args: {
  orgId: string;
  buildId: string;
  approverIds: string[];
  actorUserId: string;
  actorLabel: string;
  quoteTitle: string;
}): Promise<void> {
  const userIds = args.approverIds.filter((id) => id !== args.actorUserId);
  return bestEffort("submitted", () =>
    emit({
      orgId: args.orgId,
      type: "quote_submitted",
      buildId: args.buildId,
      userIds,
      title: "Quote awaiting your approval",
      message: `${args.actorLabel} submitted ${args.quoteTitle} for your approval`,
      refresh: true,
    }),
  );
}

/** Notify the quote owner that the chain fully cleared, unless the owner acted. */
export function notifyApproved(args: {
  orgId: string;
  buildId: string;
  dealId: string;
  quoteId: string | null;
  ownerUserId: string | null;
  actorUserId: string;
  quoteTitle: string;
}): Promise<void> {
  if (!args.ownerUserId || args.ownerUserId === args.actorUserId) return Promise.resolve();
  return bestEffort("approved", () =>
    emit({
      orgId: args.orgId,
      type: "quote_approved",
      buildId: args.buildId,
      entityId: builderEntityId(args.dealId, args.quoteId, args.buildId),
      details: { dealId: args.dealId, quoteId: args.quoteId },
      userIds: [args.ownerUserId!],
      title: "Quote approved",
      message: `Your quote ${args.quoteTitle} was approved — open the builder to export it.`,
      refresh: true,
    }),
  );
}

/** Notify the quote owner of a rejection and its reason, unless the owner acted. */
export function notifyRejected(args: {
  orgId: string;
  buildId: string;
  dealId: string;
  quoteId: string | null;
  ownerUserId: string | null;
  actorUserId: string;
  quoteTitle: string;
  reason: string;
}): Promise<void> {
  if (!args.ownerUserId || args.ownerUserId === args.actorUserId) return Promise.resolve();
  return bestEffort("rejected", () =>
    emit({
      orgId: args.orgId,
      type: "quote_rejected",
      buildId: args.buildId,
      entityId: builderEntityId(args.dealId, args.quoteId, args.buildId),
      details: { dealId: args.dealId, quoteId: args.quoteId },
      userIds: [args.ownerUserId!],
      title: "Quote rejected",
      message: `Your quote ${args.quoteTitle} was rejected: ${args.reason}`,
      refresh: true,
    }),
  );
}

// ── Computed-on-fetch alerts ──────────────────────────────────────────────────

/**
 * Synthesizes the user's stale-approval and expiry alerts in one org. Idempotent
 * per build, so it is safe to run on every feed fetch (no cron).
 */
export async function runComputedAlerts(orgId: string, userId: string, now: Date = new Date()): Promise<void> {
  const [settings] = (await client.unsafe(
    `SELECT stale_approval_hours AS "staleHours" FROM quoting_settings WHERE org_id = $1`,
    [orgId],
  )) as unknown as Array<{ staleHours: number }>;
  const staleHours = settings?.staleHours ?? 48;

  const steps = (await client.unsafe(
    `SELECT b.id AS "buildId", b.title, b.deal_id AS "dealId", a.step_order AS "stepOrder", a.state,
            a.approver_user_id AS "approverUserId", a.approver_group AS "approverGroup", a.created_at AS "createdAt"
     FROM quoting_quote_builds b JOIN quoting_approvals a ON a.build_id = b.id AND a.org_id = b.org_id
     WHERE b.org_id = $1 AND b.approval_state = 'PENDING_APPROVAL'`,
    [orgId],
  )) as unknown as Array<{
    buildId: string;
    title: string | null;
    dealId: string;
    stepOrder: number;
    state: string;
    approverUserId: string | null;
    approverGroup: unknown;
    createdAt: Date;
  }>;
  const byBuild = new Map<string, typeof steps>();
  for (const s of steps) byBuild.set(s.buildId, [...(byBuild.get(s.buildId) ?? []), s]);
  for (const [buildId, rows] of byBuild) {
    const step = currentStep(rows);
    if (!step) continue;
    const ids = step.approverUserId ? [step.approverUserId] : Array.isArray(step.approverGroup) ? (step.approverGroup as string[]) : [];
    if (!ids.includes(userId) || !isApprovalStale(new Date(step.createdAt), now, staleHours)) continue;
    await emit({
      orgId,
      type: "quote_stale_approval",
      buildId,
      userIds: [userId],
      title: "Quote approval is overdue",
      message: `Quote ${step.title?.trim() || `deal ${step.dealId}`} has been awaiting your approval for more than ${staleHours} hours.`,
      refresh: false,
    });
  }

  const exported = (await client.unsafe(
    `SELECT id, title, deal_id AS "dealId", valid_until::text AS "validUntil"
     FROM quoting_quote_builds
     WHERE org_id = $1 AND created_by_user_id = $2 AND approval_state = 'EXPORTED' AND valid_until IS NOT NULL`,
    [orgId, userId],
  )) as unknown as Array<{ id: string; title: string | null; dealId: string; validUntil: string }>;
  for (const build of exported) {
    if (!isRecentlyExpired(build.validUntil, now)) continue;
    await emit({
      orgId,
      type: "quote_expired",
      buildId: build.id,
      userIds: [userId],
      title: "Quote expired",
      message: `Your quote ${build.title?.trim() || `deal ${build.dealId}`} for deal ${build.dealId} expired on ${build.validUntil}.`,
      refresh: false,
    });
  }
}
