"use client";

import { useCallback, useEffect, useState } from "react";
import { Bell, ExternalLink } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { CreditEstimate } from "@/components/gtm/credit-estimate";
import { RoutingSettingsPanel } from "@/components/gtm/routing-settings-panel";
import { FetchJsonError, fetchJson } from "@/lib/fetch-json";
import { formatCount } from "@/lib/format";

interface Signal {
  id: string;
  type: string;
  status: string;
  title: string;
  why: string;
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
  sourceUrl: string | null;
  dismissReason: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  assignmentNote: string | null;
  dueAt: string | null;
  overdue: boolean;
}
interface Assignee { id: string; name: string; hasEmail: boolean }
interface Options { allSignals: number; monitors: { id: string; name: string }[]; owners: { id: string; name: string }[]; assignees: Assignee[] }
interface Counts { mine: number; mineOverdue: number; overdue: number; unassigned: number }
interface InboxResponse { total: number; signals: Signal[]; options: Options; counts: Counts; viewerOwnerId: string | null }
interface ListSummary { id: string; kind: "account" | "person"; name: string }
type Estimate = Parameters<typeof CreditEstimate>[0]["estimate"];

const TYPE_LABELS: Record<string, string> = {
  person_moved: "Buyer moved",
  title_changed: "Title changed",
  new_target_person: "New person at a target account",
  new_target_people_count: "New people at a target account",
};
const selectClass = "h-9 rounded-md border border-border bg-surface px-2 text-sm text-foreground";
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "—");
const dueLabel = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export default function GtmSignalsPage() {
  // Start on "assigned to me"; fall back to everything for a viewer with no HubSpot owner.
  const [filter, setFilter] = useState({ type: "", monitorId: "", ownerId: "", assignedTo: "me", status: "new" });
  const [data, setData] = useState<InboxResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [lists, setLists] = useState<ListSummary[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const q = new URLSearchParams(Object.entries(filter).filter(([, v]) => v));
    fetchJson<InboxResponse>(`/api/gtm/signals?${q}`)
      .then((b) => {
        if (cancelled) return;
        if (filter.assignedTo === "me" && !b.viewerOwnerId) {
          setFilter((f) => ({ ...f, assignedTo: "" }));
          return;
        }
        setData(b);
        setError(null);
      })
      .catch((e: unknown) => !cancelled && (setData(null), setError(e instanceof Error ? e.message : "Failed to load signals")));
    return () => {
      cancelled = true;
    };
  }, [filter, reload]);

  useEffect(() => {
    fetchJson<{ lists: ListSummary[] }>("/api/gtm/lists").then((b) => setLists(b.lists)).catch(() => setLists([]));
  }, []);

  const refresh = useCallback(() => setReload((k) => k + 1), []);
  const changed = useCallback((message: string | null) => {
    setNotice(message);
    setReload((k) => k + 1);
  }, []);

  if (error) return <ErrorState title="Could not load signals" message={error} onRetry={refresh} />;
  if (!data) return <p className="text-sm text-foreground-secondary">Loading signals…</p>;

  const noneEver = data.options.allSignals === 0;
  const { counts, viewerOwnerId } = data;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">Signals</h1>
        <p className="mt-1 text-sm text-foreground-secondary">
          Each signal is something a monitor found: a buyer who changed jobs, or a new person at an account you target. Every signal is assigned to a HubSpot owner, who is emailed with a due date. Your own signals are shown first, overdue ones at the top.
        </p>
        <p className="mt-2 text-sm text-foreground" data-testid="signal-counts">
          {viewerOwnerId && <>{formatCount(counts.mine)} assigned to you, {formatCount(counts.mineOverdue)} overdue. </>}
          Across the team, {formatCount(counts.overdue)} {counts.overdue === 1 ? "signal is" : "signals are"} overdue and {formatCount(counts.unassigned)} {counts.unassigned === 1 ? "has" : "have"} no owner.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-foreground-secondary">
          Assigned to
          <select aria-label="Assigned to" className={`mt-1 block ${selectClass}`} value={filter.assignedTo} onChange={(e) => setFilter({ ...filter, assignedTo: e.target.value })}>
            {viewerOwnerId && <option value="me">Me</option>}
            <option value="">Anyone</option>
            <option value="unassigned">No owner</option>
            {data.options.assignees.map((o) => (
              <option key={o.id} value={o.id}>{o.name}</option>
            ))}
          </select>
        </label>
        <label className="text-xs text-foreground-secondary">
          Type
          <select aria-label="Signal type" className={`mt-1 block ${selectClass}`} value={filter.type} onChange={(e) => setFilter({ ...filter, type: e.target.value })}>
            <option value="">All types</option>
            {Object.entries(TYPE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </label>
        <label className="text-xs text-foreground-secondary">
          Monitor
          <select aria-label="Monitor" className={`mt-1 block ${selectClass}`} value={filter.monitorId} onChange={(e) => setFilter({ ...filter, monitorId: e.target.value })}>
            <option value="">All monitors</option>
            {data.options.monitors.map((m) => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </select>
        </label>
        <label className="text-xs text-foreground-secondary">
          HubSpot owner
          <select aria-label="Owner" className={`mt-1 block ${selectClass}`} value={filter.ownerId} onChange={(e) => setFilter({ ...filter, ownerId: e.target.value })}>
            <option value="">All owners</option>
            {data.options.owners.map((o) => (
              <option key={o.id} value={o.id}>{o.name}</option>
            ))}
          </select>
        </label>
        <label className="text-xs text-foreground-secondary">
          Status
          <select aria-label="Status" className={`mt-1 block ${selectClass}`} value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}>
            <option value="new">Needs action</option>
            <option value="actioned">Actioned</option>
            <option value="dismissed">Dismissed</option>
            <option value="">All</option>
          </select>
        </label>
        <p className="ml-auto text-sm text-foreground-secondary">{formatCount(data.total)} {data.total === 1 ? "signal" : "signals"}</p>
      </div>

      {notice && <p role="status" className="rounded-md border border-border bg-success/10 px-3 py-2 text-sm text-foreground">{notice}</p>}

      {data.signals.length === 0 ? (
        noneEver ? (
          <EmptyState
            icon={<Bell className="h-8 w-8" />}
            title="No signals yet"
            description="Signals appear after a monitor checks a list and finds a change. Set up a monitor on a list, or start from the buyer monitor on the Lists page."
            actionLabel="Set up a monitor on a list"
            actionHref="/gtm/lists"
          />
        ) : (
          <p className="rounded-md border border-border p-4 text-sm text-foreground-secondary">
            {filter.assignedTo === "me" && !filter.type && !filter.monitorId && !filter.ownerId
              ? "Nothing assigned to you needs action. Choose Anyone under Assigned to for the rest of the team's signals."
              : filter.status === "new" && !filter.type && !filter.monitorId && !filter.ownerId && !filter.assignedTo
                ? `Nothing needs action. All ${formatCount(data.options.allSignals)} signals so far were actioned or dismissed; choose a status above to see them.`
                : "No signals match these filters."}
          </p>
        )
      ) : (
        <ul className="space-y-3">
          {data.signals.map((s) => (
            <SignalCard key={s.id} s={s} lists={lists} assignees={data.options.assignees} onChanged={changed} />
          ))}
        </ul>
      )}

      <RoutingSettingsPanel onSaved={() => changed("Routing settings saved. They apply to signals created from now on.")} />
    </div>
  );
}

function SignalCard({ s, lists, assignees, onChanged }: { s: Signal; lists: ListSummary[]; assignees: Assignee[]; onChanged: (message: string | null) => void }) {
  const [mode, setMode] = useState<"none" | "dismiss" | "reveal">("none");
  const [reason, setReason] = useState("");
  const [listId, setListId] = useState("");
  const [newOwner, setNewOwner] = useState("");
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const act = async (fn: () => Promise<string | null>) => {
    setBusy(true);
    setErr(null);
    try {
      const message = await fn();
      setMode("none");
      onChanged(message);
    } catch (e) {
      setErr(e instanceof FetchJsonError ? e.message : "Could not reach the server. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  };
  const patch = (body: object) => fetchJson(`/api/gtm/signals/${s.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  return (
    <li>
      <Card data-testid="signal">
        <CardContent className="space-y-2 pt-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-foreground-secondary">
                {TYPE_LABELS[s.type] ?? s.type}
                {s.isNewProspect && <span className="ml-2 rounded bg-success/15 px-1.5 py-0.5 text-success">New prospect</span>}
                {s.overdue && <span className="ml-2 rounded bg-danger/15 px-1.5 py-0.5 text-danger">Overdue</span>}
              </p>
              <p className="mt-1 font-medium text-foreground">{s.title}</p>
              <p className="text-sm text-foreground-secondary">{s.why}</p>
            </div>
            <div className="text-right text-xs text-foreground-secondary">
              <p>Seen {day(s.observedAt ?? s.createdAt)}{s.previousObservedAt && <> (previous check {day(s.previousObservedAt)})</>}</p>
              <p>{s.credits > 0 ? `${formatCount(s.credits)} ${s.credits === 1 ? "credit" : "credits"} spent` : "No credits spent"}</p>
              {s.monitorName && <p>Monitor: {s.monitorName}</p>}
              <p>Assigned to: {s.assigneeName ?? "No owner"}</p>
              {s.dueAt && s.status === "new" && <p className={s.overdue ? "text-danger" : undefined}>Due {dueLabel(s.dueAt)}</p>}
            </div>
          </div>
          {s.assignmentNote && <p className="text-xs text-foreground-secondary">Not routed to the record&apos;s owner: {s.assignmentNote}.</p>}
          {s.matchNote && <p className="text-xs text-foreground-secondary">{s.matchNote}</p>}
          {s.revealedEmail && <p className="text-sm">Work email: <span className="font-medium">{s.revealedEmail}</span></p>}
          {s.status === "dismissed" && s.dismissReason && <p className="text-xs text-foreground-secondary">Dismissed: {s.dismissReason}</p>}

          {s.status !== "dismissed" && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {s.hubspotUrl && (
                <a href={s.hubspotUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-accent hover:underline">
                  Open the record in HubSpot <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
              {s.sourceUrl && (
                <a href={s.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-accent hover:underline">
                  Open the source <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
              <select aria-label="Add to list" className={selectClass} value={listId} onChange={(e) => setListId(e.target.value)}>
                <option value="">Choose a list…</option>
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>{l.name} ({l.kind === "account" ? "accounts" : "people"})</option>
                ))}
              </select>
              <Button size="sm" variant="outline" disabled={!listId || busy} onClick={() => act(async () => { const r = await patch({ action: "add_to_list", listId }) as { added: number }; const name = lists.find((l) => l.id === listId)?.name ?? "the list"; return r.added ? `Added to ${name}. The signal is now marked actioned.` : `It was already on ${name}. The signal is now marked actioned.`; })}>
                Add to the chosen list
              </Button>
              {s.canReveal && (
                <Button size="sm" variant="outline" disabled={busy} onClick={async () => { setMode("reveal"); setErr(null); try { setEstimate((await fetchJson<{ estimate: Estimate }>(`/api/gtm/signals/${s.id}/reveal`)).estimate); } catch (e) { setErr(e instanceof Error ? e.message : "Could not price the reveal."); } }}>
                  Reveal the work email (paid)
                </Button>
              )}
              {s.status === "new" && (
                <>
                  <select aria-label="Reassign to" className={selectClass} value={newOwner} onChange={(e) => setNewOwner(e.target.value)}>
                    <option value="">Reassign to…</option>
                    {assignees.filter((o) => o.id !== s.assigneeId).map((o) => (
                      <option key={o.id} value={o.id}>{o.name}{o.hasEmail ? "" : " (no email)"}</option>
                    ))}
                  </select>
                  <Button size="sm" variant="outline" disabled={!newOwner || busy} onClick={() => act(async () => { await patch({ action: "reassign", ownerId: newOwner }); const name = assignees.find((o) => o.id === newOwner)?.name ?? "the new owner"; return `Reassigned to ${name}, who has been emailed.`; })}>
                    Reassign to the chosen owner
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setMode("dismiss")}>Dismiss with a reason</Button>
                </>
              )}
            </div>
          )}

          {mode === "dismiss" && (
            <div className="flex flex-wrap items-center gap-2">
              <Input aria-label="Reason for dismissing" placeholder="For example: already in touch, wrong role" value={reason} onChange={(e) => setReason(e.target.value)} className="max-w-sm" />
              <Button size="sm" disabled={!reason.trim() || busy} onClick={() => act(async () => { await patch({ action: "dismiss", reason }); return `Dismissed: ${s.title}.`; })}>Dismiss this signal</Button>
              <Button size="sm" variant="ghost" onClick={() => setMode("none")}>Cancel</Button>
            </div>
          )}

          {mode === "reveal" && (
            <div className="space-y-2 rounded-md border border-border p-3">
              {estimate ? <CreditEstimate estimate={estimate} /> : <p className="text-xs text-foreground-secondary">Pricing the reveal…</p>}
              <div className="flex gap-2">
                <Button size="sm" disabled={!estimate || busy} onClick={() => act(async () => { const r = await fetchJson<{ email: string | null }>(`/api/gtm/signals/${s.id}/reveal`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirm: true }) }); return r.email ? `Revealed the work email for ${s.title.split(",")[0]}: ${r.email}.` : "Apollo returned no email for this person. Any unused credit was released."; })}>
                  Spend the credits and reveal
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setMode("none")}>Cancel</Button>
              </div>
            </div>
          )}

          {err && <p role="alert" className="text-sm text-danger">{err}</p>}
        </CardContent>
      </Card>
    </li>
  );
}
