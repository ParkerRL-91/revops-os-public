/**
 * Routing signals to HubSpot owners and reaching them.
 *
 * Every signal is inserted through `insertSignals`, which assigns an owner and a due time in the
 * same transaction (a guard test forbids any other insert). Owners are emailed at their HubSpot
 * address, because reps mostly have no RevOps OS login; an owner who has one also gets an in-app
 * notification. Each email is claimed with a conditional UPDATE first, so it goes exactly once,
 * and the claim is released if the send fails so the hourly sweep can retry.
 */
import { and, eq, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { client, db } from "@/lib/db";
import { appConfig, users } from "@/lib/db/schema";
import { gtmRoutingSettings, gtmSignals } from "@/lib/db/gtm-schema";
import { sendEmail } from "@/lib/automation/transports/email";
import { sendInApp } from "@/lib/automation/transports/in-app";
import { env } from "@/lib/env";
import {
  DEFAULT_ROUTING,
  businessDueAt,
  deadlineDaysFor,
  deadlineKeyOf,
  parseRoutingSettings,
  resolveOwner,
  type OwnerInfo,
  type RoutingSettings,
} from "./routing";
import { notifySignals, signalHeadline } from "./service";

export type SignalInsert = typeof gtmSignals.$inferInsert & {
  /** The owner of the open deal a deal signal is about; not stored. */
  dealOwnerId?: string | null;
};
type SignalRow = typeof gtmSignals.$inferSelect;

/** HubSpot owner id → name and email, from the owners cache. */
export async function ownerDirectory(orgId: string): Promise<Map<string, OwnerInfo>> {
  const [row] = await db.select({ value: appConfig.value }).from(appConfig).where(eq(appConfig.key, `hubspot_owners:${orgId}`)).limit(1);
  const owners = new Map<string, OwnerInfo>();
  if (!row?.value) return owners;
  try {
    const parsed = JSON.parse(row.value) as { owners?: { id: string; firstName?: string; lastName?: string; email?: string }[] };
    for (const o of parsed.owners ?? []) {
      const id = String(o.id);
      const name = [o.firstName, o.lastName].filter(Boolean).join(" ").trim() || o.email || `Owner ${id}`;
      owners.set(id, { id, name, email: o.email?.trim() || null });
    }
  } catch {
    // An unreadable cache routes every signal to the pool with "Owner no longer active in HubSpot".
  }
  return owners;
}

export async function getRoutingSettings(orgId: string): Promise<RoutingSettings & { rotationCursor: number }> {
  const [r] = await db.select().from(gtmRoutingSettings).where(eq(gtmRoutingSettings.orgId, orgId)).limit(1);
  if (!r) return { ...DEFAULT_ROUTING, rotationCursor: 0 };
  return {
    timezone: r.timezone,
    deadlineDays: (r.deadlineDays ?? {}) as Record<string, number>,
    poolOwnerIds: (r.poolOwnerIds ?? []) as string[],
    emailOffOwnerIds: (r.emailOffOwnerIds ?? []) as string[],
    rotationCursor: r.rotationCursor,
  };
}

/** Validates and saves routing settings. The rotation cursor is kept. */
export async function saveRoutingSettings(orgId: string, userId: string | null, raw: unknown): Promise<RoutingSettings> {
  const owners = await ownerDirectory(orgId);
  const s = parseRoutingSettings(raw, new Set(owners.keys()));
  const values = { timezone: s.timezone, deadlineDays: s.deadlineDays, poolOwnerIds: s.poolOwnerIds, emailOffOwnerIds: s.emailOffOwnerIds, updatedBy: userId, updatedAt: new Date() };
  await db.insert(gtmRoutingSettings).values({ orgId, ...values }).onConflictDoUpdate({ target: gtmRoutingSettings.orgId, set: values });
  return s;
}

/** The HubSpot owners of the contacts and companies the signals point at. */
async function recordOwners(orgId: string, rows: { hubspotContactId?: string | null; hubspotCompanyId?: string | null }[]) {
  const contactIds = [...new Set(rows.map((r) => r.hubspotContactId).filter((v): v is string => Boolean(v)))];
  const companyIds = [...new Set(rows.map((r) => r.hubspotCompanyId).filter((v): v is string => Boolean(v)))];
  const read = async (type: string, ids: string[]) => {
    const map = new Map<string, string>();
    if (!ids.length) return map;
    const found = await client.unsafe(
      `SELECT hubspot_id, properties->>'hubspot_owner_id' AS owner_id FROM crm_objects WHERE org_id = $1::uuid AND object_type = $2 AND hubspot_id = ANY($3::text[])`,
      [orgId, type, ids]
    );
    for (const f of found) if (f.owner_id) map.set(String(f.hubspot_id), String(f.owner_id));
    return map;
  };
  return { contacts: await read("contacts", contactIds), companies: await read("companies", companyIds) };
}

/**
 * The only way a signal enters gtm_signals: assigns each one an owner and a due
 * time, inserts them, advances the round-robin cursor, then emails the owners and raises the
 * existing alerts.
 */
export async function insertSignals(orgId: string, rows: SignalInsert[], now = new Date()): Promise<SignalRow[]> {
  if (!rows.length) return [];
  const owners = await ownerDirectory(orgId);
  const recOwners = await recordOwners(orgId, rows);
  const inserted = await db.transaction(async (tx) => {
    await tx.insert(gtmRoutingSettings).values({ orgId }).onConflictDoNothing();
    // Lock the settings row so two monitor steps cannot hand the same pool slot out twice.
    const [locked] = await tx.select().from(gtmRoutingSettings).where(eq(gtmRoutingSettings.orgId, orgId)).for("update");
    const settings: RoutingSettings = {
      timezone: locked.timezone,
      deadlineDays: (locked.deadlineDays ?? {}) as Record<string, number>,
      poolOwnerIds: (locked.poolOwnerIds ?? []) as string[],
      emailOffOwnerIds: (locked.emailOffOwnerIds ?? []) as string[],
    };
    let cursor = locked.rotationCursor;
    const values = rows.map(({ dealOwnerId, ...row }) => {
      const createdAt = row.createdAt ?? now;
      const { assignment, nextCursor } = resolveOwner(
        row.type,
        {
          dealOwnerId: dealOwnerId ?? null,
          contactOwnerId: row.hubspotContactId ? recOwners.contacts.get(row.hubspotContactId) ?? null : null,
          companyOwnerId: row.hubspotCompanyId ? recOwners.companies.get(row.hubspotCompanyId) ?? null : null,
        },
        owners,
        settings.poolOwnerIds,
        cursor
      );
      cursor = nextCursor;
      const days = deadlineDaysFor(deadlineKeyOf({ type: row.type, subject: row.subject }), settings);
      return {
        ...row,
        orgId,
        createdAt,
        assignedOwnerId: assignment.ownerId,
        assignmentReason: assignment.reason,
        assignmentNote: assignment.note,
        dueAt: businessDueAt(createdAt, days, settings.timezone),
      };
    });
    const out = await tx.insert(gtmSignals).values(values).returning();
    if (cursor !== locked.rotationCursor) {
      await tx.update(gtmRoutingSettings).set({ rotationCursor: cursor }).where(eq(gtmRoutingSettings.orgId, orgId));
    }
    return out;
  });
  await deliverAssignmentEmails(orgId, inserted.map((s) => s.id), now);
  await notifySignals(orgId, inserted);
  return inserted;
}

/**
 * Routes signals raised before routing existed (assignment_reason IS NULL). The migration marked
 * them notified, so routing them sends nothing.
 */
export async function routeUnroutedSignals(orgId: string): Promise<number> {
  const pending = await db
    .select()
    .from(gtmSignals)
    .where(and(eq(gtmSignals.orgId, orgId), eq(gtmSignals.status, "new"), isNull(gtmSignals.assignmentReason)));
  if (!pending.length) return 0;
  const owners = await ownerDirectory(orgId);
  const recOwners = await recordOwners(orgId, pending);
  const settings = await getRoutingSettings(orgId);
  let cursor = settings.rotationCursor;
  for (const s of pending) {
    const { assignment, nextCursor } = resolveOwner(
      s.type,
      {
        contactOwnerId: s.hubspotContactId ? recOwners.contacts.get(s.hubspotContactId) ?? null : null,
        companyOwnerId: s.hubspotCompanyId ? recOwners.companies.get(s.hubspotCompanyId) ?? null : null,
      },
      owners,
      settings.poolOwnerIds,
      cursor
    );
    cursor = nextCursor;
    const dueAt = businessDueAt(s.createdAt, deadlineDaysFor(deadlineKeyOf(s), settings), settings.timezone);
    await db
      .update(gtmSignals)
      .set({ assignedOwnerId: assignment.ownerId, assignmentReason: assignment.reason, assignmentNote: assignment.note, dueAt })
      .where(and(eq(gtmSignals.id, s.id), isNull(gtmSignals.assignmentReason)));
  }
  if (cursor !== settings.rotationCursor) {
    await db.insert(gtmRoutingSettings).values({ orgId, rotationCursor: cursor }).onConflictDoUpdate({ target: gtmRoutingSettings.orgId, set: { rotationCursor: cursor } });
  }
  return pending.length;
}

// ─── Reaching the owner ─────────────────────

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function formatDue(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZoneName: "short" }).format(at);
}

async function hubspotLink(orgId: string, s: SignalRow): Promise<string | null> {
  const [org] = await client.unsafe(`SELECT hub_id FROM organizations WHERE id = $1::uuid`, [orgId]);
  const hubId = org?.hub_id ? String(org.hub_id) : null;
  if (!hubId) return null;
  if (s.hubspotContactId) return `https://app.hubspot.com/contacts/${hubId}/contact/${s.hubspotContactId}`;
  if (s.hubspotCompanyId) return `https://app.hubspot.com/contacts/${hubId}/company/${s.hubspotCompanyId}`;
  return null;
}

type Kind = "assignment" | "overdue";

/**
 * Sends one email (and, for owners with a login, one in-app notification) to the signal's owner
 * only. Returns false when the email failed, so the caller releases its claim.
 */
async function notifyOwner(orgId: string, s: SignalRow, kind: Kind, owners: Map<string, OwnerInfo>, settings: RoutingSettings): Promise<boolean> {
  const owner = s.assignedOwnerId ? owners.get(s.assignedOwnerId) : undefined;
  if (!owner) return true;
  const { title, why } = signalHeadline(s);
  const due = s.dueAt ? formatDue(s.dueAt, settings.timezone) : null;
  const link = await hubspotLink(orgId, s);
  const heading = kind === "overdue" ? `Overdue: ${title}` : title;
  const message = [
    escapeHtml(why),
    due ? `${kind === "overdue" ? "It was due" : "Please act by"} ${escapeHtml(due)}.` : "",
    link ? `<a href="${escapeHtml(link)}">Open it in HubSpot</a>` : "",
  ]
    .filter(Boolean)
    .join("<br/>");
  const payload = { orgId, title: escapeHtml(heading).slice(0, 250), message, severity: kind === "overdue" ? ("warning" as const) : ("info" as const), sourceType: "gtm_signal", sourceId: s.id };

  const [appUser] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.orgId, orgId), eq(users.hubspotOwnerId, owner.id)))
    .limit(1);
  if (appUser) await sendInApp({ ...payload, title: heading.slice(0, 250), message: `${why}${due ? ` Due ${due}.` : ""}` }, { userId: appUser.id });

  if (!owner.email || settings.emailOffOwnerIds.includes(owner.id)) return true;
  const result = await sendEmail(payload, { emailRecipients: [owner.email], emailFrom: env.EMAIL_FROM });
  return result.status !== "failed";
}

/** Claims and sends the assignment email for each signal that has not had one. */
export async function deliverAssignmentEmails(orgId: string, ids: string[], now = new Date()): Promise<number> {
  if (!ids.length) return 0;
  const claimed = await db
    .update(gtmSignals)
    .set({ assignmentNotifiedAt: now })
    .where(and(eq(gtmSignals.orgId, orgId), inArray(gtmSignals.id, ids), isNull(gtmSignals.assignmentNotifiedAt), isNotNull(gtmSignals.assignedOwnerId)))
    .returning();
  return sendClaimed(orgId, claimed, "assignment");
}

async function sendClaimed(orgId: string, claimed: SignalRow[], kind: Kind): Promise<number> {
  if (!claimed.length) return 0;
  const owners = await ownerDirectory(orgId);
  const settings = await getRoutingSettings(orgId);
  let sent = 0;
  for (const s of claimed) {
    let ok = false;
    try {
      ok = await notifyOwner(orgId, s, kind, owners, settings);
    } catch (e) {
      console.error(`[gtm-routing] ${kind} notification for signal ${s.id} failed`, e);
    }
    if (ok) {
      sent++;
      continue;
    }
    const column = kind === "assignment" ? { assignmentNotifiedAt: null } : { overdueNotifiedAt: null };
    await db.update(gtmSignals).set(column).where(eq(gtmSignals.id, s.id));
  }
  return sent;
}

export interface SweepResult {
  orgId: string;
  routed: number;
  assignmentEmails: number;
  overdue: number;
}

/**
 * The hourly sweep: routes pre-routing signals, retries assignment emails whose
 * claim was released, and marks signals overdue — each overdue signal is claimed once, so its
 * owner gets exactly one overdue email.
 */
export async function sweepSignalDeadlines(now = new Date(), onlyOrgId?: string): Promise<SweepResult[]> {
  const orgRows = await client.unsafe(
    `SELECT DISTINCT org_id FROM gtm_signals WHERE status = 'new' ${onlyOrgId ? "AND org_id = $1::uuid" : ""}`,
    onlyOrgId ? [onlyOrgId] : []
  );
  const results: SweepResult[] = [];
  for (const { org_id } of orgRows) {
    const orgId = String(org_id);
    const routed = await routeUnroutedSignals(orgId);
    const unsent = await db
      .select({ id: gtmSignals.id })
      .from(gtmSignals)
      .where(and(eq(gtmSignals.orgId, orgId), eq(gtmSignals.status, "new"), isNull(gtmSignals.assignmentNotifiedAt), isNotNull(gtmSignals.assignedOwnerId)));
    const assignmentEmails = await deliverAssignmentEmails(orgId, unsent.map((u) => u.id), now);
    const overdue = await deliverOverdueEmails(orgId, null, now);
    results.push({ orgId, routed, assignmentEmails, overdue });
  }
  return results;
}

/** Claims and sends the overdue email for open signals past their due time (all of the org's, or `ids`). */
async function deliverOverdueEmails(orgId: string, ids: string[] | null, now: Date): Promise<number> {
  const claimed = await db
    .update(gtmSignals)
    .set({ overdueNotifiedAt: now })
    .where(
      and(
        eq(gtmSignals.orgId, orgId),
        eq(gtmSignals.status, "new"),
        isNull(gtmSignals.overdueNotifiedAt),
        lte(gtmSignals.dueAt, now),
        ...(ids ? [inArray(gtmSignals.id, ids)] : [])
      )
    )
    .returning();
  return sendClaimed(orgId, claimed, "overdue");
}

// ─── Reassignment ───────────────────────────────────────────

export class RoutingError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/**
 * Moves a signal to another HubSpot owner and emails them once. A signal that is still open and
 * already past its due time is sent as an overdue email ("It was due …"), not as a fresh
 * assignment asking them to act by a time that has passed. The caller audits.
 */
export async function reassignSignal(orgId: string, signalId: string, ownerId: string, now = new Date()): Promise<{ from: string | null; to: string }> {
  const [current] = await db.select().from(gtmSignals).where(and(eq(gtmSignals.id, signalId), eq(gtmSignals.orgId, orgId))).limit(1);
  if (!current) throw new RoutingError("No such signal", 404);
  const owners = await ownerDirectory(orgId);
  const owner = owners.get(ownerId);
  if (!owner) throw new RoutingError("That owner is not in HubSpot.");
  const pastDue = current.status === "new" && current.dueAt !== null && current.dueAt <= now;
  await db
    .update(gtmSignals)
    .set({
      assignedOwnerId: owner.id,
      assignmentReason: "reassigned",
      assignmentNote: null,
      assignmentNotifiedAt: pastDue ? now : null,
      overdueNotifiedAt: pastDue ? null : current.overdueNotifiedAt,
    })
    .where(and(eq(gtmSignals.id, signalId), eq(gtmSignals.orgId, orgId)));
  if (pastDue) await deliverOverdueEmails(orgId, [signalId], now);
  else await deliverAssignmentEmails(orgId, [signalId], now);
  return { from: current.assignedOwnerId, to: owner.id };
}
