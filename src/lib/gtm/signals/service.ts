/**
 * The signals inbox: every prospect signal a monitor raised, with why it
 * matters, what it cost, and what to do next. Also routes new signals into the existing alert
 * system (notification events for per-user preferences, plus org alert rules) — no new path.
 */
import { and, eq } from "drizzle-orm";
import { client, db } from "@/lib/db";
import { organizations } from "@/lib/db/schema";
import { gtmLists, gtmSignals } from "@/lib/db/gtm-schema";
import type { DetectedEvent, EventType } from "@/lib/notifications/event-detector";
import { dispatchRuleAlerts } from "@/lib/notifications/rule-dispatch";
import { reserveCredits, settleCredits } from "../credits";
import { accountIdentity } from "../matching/normalize";
import { estimateApollo } from "../providers/apollo/costs";
import type { CreditEstimate, GtmProvider } from "../providers/types";
import { addAccounts, addContacts, ownerNames } from "../lists/service";

export class SignalError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

type SignalRow = typeof gtmSignals.$inferSelect;

interface JobSide {
  employerName?: string | null;
  employerDomain?: string | null;
  title?: string | null;
}

/** The shapes the monitor engine writes into gtm_signals.subject and .evidence. */
export interface SignalSubject {
  personName?: string;
  title?: string | null;
  accountName?: string;
  accountDomain?: string | null;
  providerId?: string;
  count?: number;
  from?: JobSide;
  to?: JobSide;
  prospect?: { label?: string; inHubSpot?: boolean; accountName?: string | null; hubspotCompanyId?: string | null; isCustomer?: boolean; hasOpenDeal?: boolean };
  revealed?: { email: string | null; at: string; by: string | null };
}

interface SignalEvidence {
  observedAt?: string;
  previousObservedAt?: string | null;
  match?: { found: boolean; method?: string | null; note?: string };
}

function matchNoteOf(evidence: SignalEvidence): string | null {
  if (!evidence.match) return null;
  return evidence.match.found ? `Matched in HubSpot on ${String(evidence.match.method ?? "name").replace(/_/g, " ")}` : evidence.match.note ?? null;
}

/** The alert event a signal raises; null for none. */
export function signalEventType(s: Pick<SignalRow, "type" | "subject">): EventType | null {
  const prospect = (s.subject as { prospect?: { label?: string } }).prospect;
  if (s.type === "person_moved") return prospect?.label === "new_prospect" ? "gtm_new_prospect" : "gtm_buyer_moved";
  if (s.type === "title_changed") return "gtm_buyer_moved";
  if (s.type === "new_target_person" || s.type === "new_target_people_count") return "gtm_new_target_person";
  return null;
}

/** A one-line, plain statement of what happened and why it matters. */
export function signalHeadline(s: Pick<SignalRow, "type" | "subject">): { title: string; why: string } {
  const sub = s.subject as SignalSubject;
  switch (s.type) {
    case "person_moved": {
      const to = sub.to?.employerName ?? sub.to?.employerDomain ?? "a new organization";
      const from = sub.from?.employerName ?? sub.from?.employerDomain ?? "their previous organization";
      const p = sub.prospect ?? {};
      return {
        title: `${sub.personName} moved from ${from} to ${to}${sub.to?.title ? ` as ${sub.to.title}` : ""}`,
        why:
          p.label === "new_prospect"
            ? `${to} is not a customer and has no open deal${p.inHubSpot ? " (it is already in HubSpot)" : ""}: a warm introduction at a new prospect.`
            : `${p.accountName ?? to} is already ${p.isCustomer ? "a customer" : "in an open deal"}: a contact you know now sits inside that account.`,
      };
    }
    case "title_changed":
      return {
        title: `${sub.personName} changed title at ${sub.to?.employerName ?? "their organization"}: ${sub.from?.title ?? "—"} → ${sub.to?.title ?? "—"}`,
        why: "A buyer's new role can change who decides and what they need.",
      };
    case "new_target_person":
      return {
        title: `${sub.personName}${sub.title ? `, ${sub.title}` : ""}, appeared at ${sub.accountName}`,
        why: "A new person with a title you are watching at an account on your list.",
      };
    case "new_target_people_count":
      return {
        title: `${sub.count} new ${sub.count === 1 ? "person" : "people"} with a watched title at ${sub.accountName}`,
        why: "Names are not stored for people in the UK, EEA or Switzerland; open the account in Apollo to see them.",
      };
    default:
      return { title: s.type, why: "" };
  }
}

// ─── Routing new signals into alerts ─────────────────────────────

/**
 * Records notification events (delivered per user preferences by the notifications cron) and
 * dispatches org alert rules immediately. Called by the monitor engine after a step.
 */
export async function notifySignals(orgId: string, signals: SignalRow[]): Promise<{ events: number }> {
  const events: DetectedEvent[] = [];
  for (const s of signals) {
    const eventType = signalEventType(s);
    if (!eventType) continue;
    const { title, why } = signalHeadline(s);
    const event: DetectedEvent = {
      eventType,
      severity: eventType === "gtm_new_prospect" ? "warning" : "info",
      entityType: "gtm_signal",
      entityId: s.id,
      title,
      details: { why, signalId: s.id, link: "/gtm/signals" },
    };
    events.push(event);
  }
  if (events.length === 0) return { events: 0 };
  for (const e of events) {
    await client.unsafe(
      `INSERT INTO notification_events (org_id, event_type, severity, entity_type, entity_id, title, details) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::jsonb)`,
      [orgId, e.eventType, e.severity, e.entityType, e.entityId, e.title.slice(0, 255), JSON.stringify(e.details)]
    );
  }
  await dispatchRuleAlerts(orgId, events);
  return { events: events.length };
}

// ─── Reading the inbox ───────────────────────────────────────────

export interface SignalView {
  id: string;
  type: string;
  status: string;
  title: string;
  why: string;
  monitorId: string | null;
  monitorName: string | null;
  createdAt: string;
  observedAt: string | null;
  previousObservedAt: string | null;
  credits: number;
  ownerName: string | null;
  hubspotUrl: string | null;
  isNewProspect: boolean;
  canReveal: boolean;
  revealedEmail: string | null;
  matchNote: string | null;
  /** A link to the signal's public source, when it has one. */
  sourceUrl: string | null;
  dismissReason: string | null;
  /** The HubSpot owner the signal is routed to. */
  assigneeId: string | null;
  assigneeName: string | null;
  assignmentNote: string | null;
  dueAt: string | null;
  overdue: boolean;
}

export interface SignalFilter {
  type?: string | null;
  monitorId?: string | null;
  ownerId?: string | null;
  /** A HubSpot owner id, or "unassigned". Overdue signals sort first. */
  assignedTo?: string | null;
  status?: string | null;
  limit?: number;
  offset?: number;
}

/** HubSpot's owners API lists active owners only, so an id missing from the cache is an archived owner, not an unassigned record. */
const INACTIVE_OWNER = "Owner no longer active in HubSpot";

const NEW_PROSPECT_SQL = `(s.type = 'new_target_person' OR (s.type = 'person_moved' AND s.subject->'prospect'->>'label' = 'new_prospect'))`;

export async function listSignals(orgId: string, f: SignalFilter = {}): Promise<{ total: number; signals: SignalView[] }> {
  const params: unknown[] = [orgId];
  const where: string[] = [];
  if (f.type) where.push(`AND s.type = $${params.push(f.type)}`);
  if (f.monitorId) where.push(`AND s.monitor_id = $${params.push(f.monitorId)}::uuid`);
  if (f.status) where.push(`AND s.status = $${params.push(f.status)}`);
  if (f.assignedTo === "unassigned") where.push(`AND s.assigned_owner_id IS NULL`);
  else if (f.assignedTo) where.push(`AND s.assigned_owner_id = $${params.push(f.assignedTo)}`);
  if (f.ownerId) where.push(`AND coalesce(p.properties->>'hubspot_owner_id', c.properties->>'hubspot_owner_id') = $${params.push(f.ownerId)}`);
  const from = `FROM gtm_signals s
    LEFT JOIN gtm_monitors m ON m.id = s.monitor_id
    LEFT JOIN crm_objects p ON p.org_id = s.org_id AND p.object_type = 'contacts' AND p.hubspot_id = s.hubspot_contact_id
    LEFT JOIN crm_objects c ON c.org_id = s.org_id AND c.object_type = 'companies' AND c.hubspot_id = s.hubspot_company_id
    WHERE s.org_id = $1::uuid ${where.join(" ")}`;
  const [{ n }] = await client.unsafe(`SELECT count(*)::int AS n ${from}`, params as never[]);
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  const offset = Math.max(f.offset ?? 0, 0);
  // This week's new prospects first, then everything newest first.
  const rows = await client.unsafe(
    `SELECT s.*, m.name AS monitor_name,
       to_char(s.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_iso,
       coalesce(p.properties->>'hubspot_owner_id', c.properties->>'hubspot_owner_id') AS owner_id,
       to_char(s.due_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS due_iso,
       (s.status = 'new' AND s.due_at IS NOT NULL AND s.due_at <= (now() AT TIME ZONE 'UTC')) AS is_overdue,
       (s.created_at >= (now() AT TIME ZONE 'UTC') - interval '7 days' AND ${NEW_PROSPECT_SQL} AND s.status = 'new') AS fresh_prospect
     ${from}
     ORDER BY ${f.assignedTo ? "is_overdue DESC, s.due_at ASC NULLS LAST, " : ""}fresh_prospect DESC, s.created_at DESC, s.id
     LIMIT ${limit} OFFSET ${offset}`,
    params as never[]
  );
  const [org] = await db.select({ hubId: organizations.hubId }).from(organizations).where(eq(organizations.id, orgId)).limit(1);
  const owners = await ownerNames(orgId);
  const signals = rows.map((r): SignalView => {
    const subject = r.subject as SignalSubject;
    const evidence = r.evidence as SignalEvidence;
    const { title, why } = signalHeadline({ type: String(r.type), subject });
    const hubspotUrl = org?.hubId
      ? r.hubspot_contact_id
        ? `https://app.hubspot.com/contacts/${org.hubId}/contact/${r.hubspot_contact_id}`
        : r.hubspot_company_id
          ? `https://app.hubspot.com/contacts/${org.hubId}/company/${r.hubspot_company_id}`
          : null
      : null;
    return {
      id: String(r.id),
      type: String(r.type),
      status: String(r.status),
      title,
      why,
      monitorId: (r.monitor_id as string | null) ?? null,
      monitorName: (r.monitor_name as string | null) ?? null,
      createdAt: String(r.created_iso),
      observedAt: evidence.observedAt ?? null,
      previousObservedAt: evidence.previousObservedAt ?? null,
      credits: Number(r.credits),
      ownerName: r.owner_id ? owners.get(String(r.owner_id)) ?? INACTIVE_OWNER : null,
      hubspotUrl,
      isNewProspect: r.type === "new_target_person" || (r.type === "person_moved" && subject.prospect?.label === "new_prospect"),
      canReveal: r.type === "new_target_person" && !subject.revealed?.email && Boolean(subject.providerId),
      revealedEmail: subject.revealed?.email ?? null,
      matchNote: matchNoteOf(evidence),
      sourceUrl: typeof (subject as { url?: unknown }).url === "string" ? String((subject as { url?: string }).url) : null,
      dismissReason: (r.dismiss_reason as string | null) ?? null,
      assigneeId: (r.assigned_owner_id as string | null) ?? null,
      assigneeName: r.assigned_owner_id ? owners.get(String(r.assigned_owner_id)) ?? INACTIVE_OWNER : null,
      assignmentNote: (r.assignment_note as string | null) ?? null,
      dueAt: (r.due_iso as string | null) ?? null,
      overdue: Boolean(r.is_overdue),
    };
  });
  return { total: Number(n), signals };
}

async function getSignal(orgId: string, id: string): Promise<SignalRow> {
  const [s] = await db.select().from(gtmSignals).where(and(eq(gtmSignals.id, id), eq(gtmSignals.orgId, orgId))).limit(1);
  if (!s) throw new SignalError("No such signal", 404);
  return s;
}

// ─── Actions ─────────────────────────────────────────────────────

export async function dismissSignal(orgId: string, id: string, userId: string | null, reason: string): Promise<void> {
  const text = reason.trim();
  if (!text) throw new SignalError("Say why you are dismissing it, so the next person knows.");
  await getSignal(orgId, id);
  await db
    .update(gtmSignals)
    .set({ status: "dismissed", dismissReason: text.slice(0, 500), actedBy: userId, actedAt: new Date() })
    .where(and(eq(gtmSignals.id, id), eq(gtmSignals.orgId, orgId)));
}

/**
 * Adds what a signal points at to a list: the new employer (moves) or the account (new people)
 * to an account list; the HubSpot contact to a people list. Apollo-only people never become
 * people-list members.
 */
export async function addSignalToList(orgId: string, id: string, userId: string | null, listId: string): Promise<{ added: number }> {
  const s = await getSignal(orgId, id);
  const [list] = await db.select({ kind: gtmLists.kind }).from(gtmLists).where(and(eq(gtmLists.id, listId), eq(gtmLists.orgId, orgId))).limit(1);
  if (!list) throw new SignalError("No such list", 404);
  const sub = s.subject as SignalSubject;
  let added = 0;
  if (list.kind === "account") {
    const name = s.type === "person_moved" ? sub.to?.employerName ?? null : sub.accountName ?? null;
    const domain = s.type === "person_moved" ? sub.to?.employerDomain ?? null : sub.accountDomain ?? null;
    const hubspotCompanyId = s.type === "person_moved" ? sub.prospect?.hubspotCompanyId ?? null : s.hubspotCompanyId;
    if (!name && !domain) throw new SignalError("This signal has no organization to add.");
    const identity = accountIdentity({ name: name ?? "", domain });
    added = (await addAccounts(orgId, listId, userId, "signal", [{ entityKey: hubspotCompanyId ? `hs:${hubspotCompanyId}` : identity.entityKey, name, domain: identity.domainKey ?? domain, hubspotCompanyId }])).added;
  } else {
    if (!s.hubspotContactId) throw new SignalError("Only HubSpot contacts can join a people list. Add this person to HubSpot first.");
    added = (await addContacts(orgId, listId, userId, "signal", [s.hubspotContactId])).added;
  }
  await db.update(gtmSignals).set({ status: "actioned", actedBy: userId, actedAt: new Date() }).where(eq(gtmSignals.id, s.id));
  return { added };
}

export function revealEstimate(): CreditEstimate {
  return estimateApollo({ kind: "enrichPerson", count: 1 });
}

/**
 * Paid: reveals the work email of a new person a monitor found. Reserved under the "reveals"
 * scope before Apollo is called; only storable people ever reach this.
 */
export async function revealSignal(orgId: string, id: string, userId: string | null, provider: GtmProvider | null): Promise<{ email: string | null; credits: number }> {
  const s = await getSignal(orgId, id);
  const sub = s.subject as SignalSubject;
  if (s.type !== "new_target_person" || !sub.providerId) throw new SignalError("Only a new person found by a monitor can be revealed.");
  if (sub.revealed?.email) return { email: sub.revealed.email, credits: 0 };
  if (!provider) throw new SignalError("Connect Apollo on Sources and credits first.", 409);
  const estimate = revealEstimate();
  const r = await reserveCredits({ orgId, provider: "apollo", scope: { type: "reveal", id: "reveals" }, operation: "personMatch", estimate });
  if (!r.ok) {
    throw new SignalError(
      r.reason === "no_cap" ? "No monthly credit cap is set, so reveals are blocked." : r.reason === "budget_exceeded" ? "The reveals budget is used up this month." : "This month's credit cap is reached.",
      402
    );
  }
  let spent = 0;
  let email: string | null = null;
  try {
    const page = await provider.enrichPeople!([{ providerId: sub.providerId }]);
    spent = page.cost.quantity;
    email = page.items.find((p) => p.providerId)?.email ?? null;
  } finally {
    await settleCredits({ orgId, provider: "apollo", scope: { type: "reveal", id: "reveals" }, operation: "personMatch", reserved: r.reserved, cost: { quantity: spent } });
  }
  await db
    .update(gtmSignals)
    .set({
      subject: { ...sub, revealed: { email, at: new Date().toISOString(), by: userId } },
      credits: String(Number(s.credits) + spent),
      status: "actioned",
      actedBy: userId,
      actedAt: new Date(),
    })
    .where(eq(gtmSignals.id, s.id));
  return { email, credits: spent };
}

/**
 * Open-signal counts for the inbox header: the viewer's own open and overdue
 * signals when they are mapped to a HubSpot owner, and the org's overdue and unassigned totals.
 */
export async function signalCounts(orgId: string, ownerId: string | null): Promise<{ mine: number; mineOverdue: number; overdue: number; unassigned: number }> {
  const [r] = await client.unsafe(
    `SELECT
       count(*) FILTER (WHERE assigned_owner_id = $2)::int AS mine,
       count(*) FILTER (WHERE assigned_owner_id = $2 AND due_at <= (now() AT TIME ZONE 'UTC'))::int AS mine_overdue,
       count(*) FILTER (WHERE due_at <= (now() AT TIME ZONE 'UTC'))::int AS overdue,
       count(*) FILTER (WHERE assigned_owner_id IS NULL)::int AS unassigned
     FROM gtm_signals WHERE org_id = $1::uuid AND status = 'new'`,
    [orgId, ownerId ?? ""]
  );
  return { mine: Number(r.mine), mineOverdue: Number(r.mine_overdue), overdue: Number(r.overdue), unassigned: Number(r.unassigned) };
}

/** The monitors and owners that actually appear on this org's signals, for the inbox filters. */
export async function signalFilterOptions(orgId: string): Promise<{ allSignals: number; monitors: { id: string; name: string }[]; owners: { id: string; name: string }[] }> {
  const [{ n }] = await client.unsafe(`SELECT count(*)::int AS n FROM gtm_signals WHERE org_id = $1::uuid`, [orgId]);
  const monitors = await client.unsafe(
    `SELECT DISTINCT m.id, m.name FROM gtm_signals s JOIN gtm_monitors m ON m.id = s.monitor_id WHERE s.org_id = $1::uuid ORDER BY m.name`,
    [orgId]
  );
  const ownerIds = await client.unsafe(
    `SELECT DISTINCT coalesce(p.properties->>'hubspot_owner_id', c.properties->>'hubspot_owner_id') AS id
       FROM gtm_signals s
       LEFT JOIN crm_objects p ON p.org_id = s.org_id AND p.object_type = 'contacts' AND p.hubspot_id = s.hubspot_contact_id
       LEFT JOIN crm_objects c ON c.org_id = s.org_id AND c.object_type = 'companies' AND c.hubspot_id = s.hubspot_company_id
      WHERE s.org_id = $1::uuid`,
    [orgId]
  );
  const names = await ownerNames(orgId);
  const owners = ownerIds
    .map((r) => (r.id ? { id: String(r.id), name: names.get(String(r.id)) ?? INACTIVE_OWNER } : null))
    .filter((o): o is { id: string; name: string } => o !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
  return { allSignals: Number(n), monitors: monitors.map((m) => ({ id: String(m.id), name: String(m.name) })), owners };
}
