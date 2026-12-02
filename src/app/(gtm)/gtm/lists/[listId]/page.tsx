"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { Users } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { FetchJsonError, fetchJson } from "@/lib/fetch-json";
import { formatCount } from "@/lib/format";
import { ListMonitors } from "@/components/gtm/list-monitors";

type MatchLabel = "customer" | "open_deal" | "in_hubspot" | "net_new";
interface Member { id: string; memberKey: string; aliases: string[]; source: string; name: string | null; detail: string | null; match: MatchLabel; matchNote: string; ownerName: string | null }
interface Page { list: { id: string; kind: "account" | "person"; name: string; members: number }; total: number; members: Member[] }
interface Options { industries: { value: string; count: number }[]; countries: { value: string; count: number }[]; owners: { id: string; name: string }[] }
interface PreviewRow { line: number; name?: string | null; domain?: string | null; email?: string | null; error: string | null }
interface Preview { rows: PreviewRow[]; accepted: number; rejected: number; headerError: string | null }

const MATCH: Record<MatchLabel, { text: string; style: string }> = {
  customer: { text: "Customer", style: "border-warning/30 bg-warning/10 text-warning" },
  open_deal: { text: "Open deal", style: "border-accent/30 bg-accent/10 text-accent" },
  in_hubspot: { text: "In HubSpot", style: "border-border bg-background-secondary text-foreground-secondary" },
  net_new: { text: "Net new", style: "border-success/30 bg-success/10 text-success" },
};
const PAGE = 100;
const SELECT = "mt-1 block h-9 rounded-md border border-border bg-surface px-2 text-sm text-foreground";

export default function GtmListPage() {
  const { listId } = useParams<{ listId: string }>();
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload((k) => k + 1), []);
  const [monitorNames, setMonitorNames] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    const qs = new URLSearchParams({ offset: String(offset), ...(query ? { q: query } : {}) });
    fetchJson<Page>(`/api/gtm/lists/${encodeURIComponent(listId)}?${qs}`)
      .then((b) => !cancelled && (setPage(b), setError(null)))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "Failed to load the list"));
    return () => {
      cancelled = true;
    };
  }, [listId, offset, query, reload]);

  if (error && !page) return <ErrorState title="Could not load this list" message={error} onRetry={refresh} />;
  if (!page) return <p className="text-sm text-foreground-secondary">Loading the list…</p>;
  const isPeople = page.list.kind === "person";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href="/gtm/lists" className="text-xs text-foreground-secondary hover:underline">← Lists</Link>
          <h1 className="text-2xl font-semibold text-foreground">{page.list.name}</h1>
          <p className="mt-1 text-sm text-foreground-secondary">
            {formatCount(page.list.members)} {isPeople ? "people" : "accounts"}. Adding to a list uses no credits.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <a href={`/api/gtm/lists/${encodeURIComponent(listId)}/export`} className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground hover:bg-background-tertiary">
            Export CSV
          </a>
          <DeleteList listId={listId} name={page.list.name} monitors={monitorNames} />
        </div>
      </div>

      <AddMembers listId={listId} isPeople={isPeople} onAdded={() => (setOffset(0), refresh())} />

      <ListMonitors listId={listId} isPeople={isPeople} onNames={setMonitorNames} />

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 pb-3">
          <CardTitle className="text-base">Members</CardTitle>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setOffset(0);
              setQuery(q.trim());
            }}
          >
            <Input aria-label="Search members" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or domain" className="w-64" />
          </form>
        </CardHeader>
        <CardContent className="p-0">
          {error && <p role="alert" className="border-b border-border bg-danger/10 px-4 py-2 text-sm text-danger">{error}</p>}
          {page.total === 0 ? (
            <div className="p-4">
              <EmptyState
                compact
                icon={<Users className="h-6 w-6 text-foreground-muted" />}
                title={query ? "Nothing matches that search" : "This list is empty"}
                description={query ? "Try a different name or domain." : "Add members above from HubSpot, a CSV file or by hand."}
                actionLabel=""
              />
            </div>
          ) : (
            <>
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-background-secondary text-left text-xs uppercase tracking-wide text-foreground-secondary">
                  <tr><th className="px-4 py-2">{isPeople ? "Person" : "Account"}</th><th>HubSpot status</th><th>Owner</th><th className="pr-4">Added from</th></tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {page.members.map((m) => (
                    <tr key={m.id}>
                      <td className="px-4 py-2">
                        <p className="font-medium text-foreground">{m.name ?? "—"}</p>
                        {m.detail && <p className="text-xs text-foreground-secondary">{m.detail}</p>}
                      </td>
                      <td>
                        <Badge variant="outline" className={MATCH[m.match].style} title={m.matchNote}>{MATCH[m.match].text}</Badge>
                        <p className="mt-0.5 text-xs text-foreground-muted">{m.matchNote}</p>
                      </td>
                      <td className="text-foreground-secondary">{m.ownerName ?? "Unassigned owner"}</td>
                      <td className="pr-4 text-foreground-secondary">{m.source === "hubspot" ? "HubSpot" : m.source === "csv" ? "CSV" : m.source === "run" ? "GTM run" : "By hand"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="flex items-center justify-between px-4 py-2 text-xs text-foreground-secondary">
                <span>
                  {formatCount(offset + 1)}–{formatCount(Math.min(offset + PAGE, page.total))} of {formatCount(page.total)}
                </span>
                <span className="flex gap-2">
                  <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</Button>
                  <Button size="sm" variant="outline" disabled={offset + PAGE >= page.total} onClick={() => setOffset(offset + PAGE)}>Next</Button>
                </span>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function AddMembers({ listId, isPeople, onAdded }: { listId: string; isPeople: boolean; onAdded: () => void }) {
  const [tab, setTab] = useState<"hubspot" | "csv" | "manual">("hubspot");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const done = (text: string) => {
    setMessage({ ok: true, text });
    onAdded();
  };
  const fail = (e: unknown, fallback: string) => setMessage({ ok: false, text: e instanceof FetchJsonError ? e.message : fallback });

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Add {isPeople ? "people" : "accounts"}</CardTitle>
        <div role="tablist" className="mt-2 flex gap-1">
          {(["hubspot", "csv", "manual"] as const).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              onClick={() => (setTab(t), setMessage(null))}
              className={`rounded-md px-3 py-1 text-sm ${tab === t ? "bg-background-tertiary text-foreground" : "text-foreground-secondary hover:text-foreground"}`}
            >
              {t === "hubspot" ? "From HubSpot" : t === "csv" ? "From a CSV file" : "By hand"}
            </button>
          ))}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {tab === "hubspot" && <FromHubSpot listId={listId} isPeople={isPeople} onDone={done} onFail={fail} />}
        {tab === "csv" && <FromCsv listId={listId} isPeople={isPeople} onDone={done} onFail={fail} />}
        {tab === "manual" && <ByHand listId={listId} isPeople={isPeople} onDone={done} onFail={fail} />}
        {message && <p role={message.ok ? "status" : "alert"} className={`text-xs ${message.ok ? "text-success" : "text-danger"}`}>{message.text}</p>}
      </CardContent>
    </Card>
  );
}

type AddProps = { listId: string; isPeople: boolean; onDone: (text: string) => void; onFail: (e: unknown, fallback: string) => void };

function FromHubSpot({ listId, isPeople, onDone, onFail }: AddProps) {
  const [opts, setOpts] = useState<Options | null>(null);
  const [optsError, setOptsError] = useState<string | null>(null);
  const [f, setF] = useState({ ownerId: "", industry: "", country: "", dealStatus: "any" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchJson<Options>("/api/gtm/lists/options").then(setOpts).catch((e: unknown) => setOptsError(e instanceof Error ? e.message : "Failed to load filters"));
  }, []);

  async function add() {
    setBusy(true);
    try {
      const r = await fetchJson<{ matched: number; added: number; skipped: number }>(`/api/gtm/lists/${encodeURIComponent(listId)}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: "hubspot", filter: f }),
      });
      onDone(`${formatCount(r.matched)} matched in HubSpot; ${formatCount(r.added)} added${r.skipped ? `, ${formatCount(r.skipped)} already on the list` : ""}.`);
    } catch (e) {
      onFail(e, "Could not reach the server. Nothing was added.");
    } finally {
      setBusy(false);
    }
  }

  if (optsError) return <p role="alert" className="text-xs text-danger">Could not load the HubSpot filters ({optsError}).</p>;
  if (!opts) return <p className="text-xs text-foreground-secondary">Loading HubSpot filters…</p>;
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div>
        <Label htmlFor="f-owner">Owner</Label>
        <select id="f-owner" className={SELECT} value={f.ownerId} onChange={(e) => setF({ ...f, ownerId: e.target.value })}>
          <option value="">Any owner</option>
          {opts.owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </div>
      <div>
        <Label htmlFor="f-industry">Industry{isPeople ? " (of their company)" : ""}</Label>
        <select id="f-industry" className={SELECT} value={f.industry} onChange={(e) => setF({ ...f, industry: e.target.value })}>
          <option value="">Any industry</option>
          {opts.industries.map((o) => <option key={o.value} value={o.value}>{o.value} ({formatCount(o.count)})</option>)}
        </select>
      </div>
      <div>
        <Label htmlFor="f-country">Country</Label>
        <select id="f-country" className={SELECT} value={f.country} onChange={(e) => setF({ ...f, country: e.target.value })}>
          <option value="">Any country</option>
          {opts.countries.map((o) => <option key={o.value} value={o.value}>{o.value} ({formatCount(o.count)})</option>)}
        </select>
      </div>
      <div>
        <Label htmlFor="f-deal">Deals{isPeople ? " (their company)" : ""}</Label>
        <select id="f-deal" className={SELECT} value={f.dealStatus} onChange={(e) => setF({ ...f, dealStatus: e.target.value })}>
          <option value="any">Any</option>
          <option value="won">Has a won deal</option>
          <option value="open">Has an open deal</option>
          <option value="none">No deals</option>
        </select>
      </div>
      <Button size="sm" onClick={add} disabled={busy}>{busy ? "Adding…" : "Add matching records"}</Button>
    </div>
  );
}

function FromCsv({ listId, isPeople, onDone, onFail }: AddProps) {
  const [csv, setCsv] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(commit: boolean) {
    if (!csv) return;
    setBusy(true);
    try {
      const r = await fetchJson<{ preview: Preview; added: number }>(`/api/gtm/lists/${encodeURIComponent(listId)}/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csv, commit }),
      });
      setPreview(r.preview);
      if (commit) {
        onDone(`${formatCount(r.added)} added from ${fileName}. ${formatCount(r.preview.rejected)} rows were not imported (listed below).`);
      }
    } catch (e) {
      onFail(e, "Could not reach the server. Nothing was imported.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-foreground-secondary">
        {isPeople
          ? "Needs an email column. Each email must belong to a HubSpot contact: people are only kept as HubSpot contacts."
          : "Needs a company name, domain or website column. A country column is used when present."}
      </p>
      <input
        type="file"
        accept=".csv,text/csv"
        aria-label="CSV file"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          setPreview(null);
          if (!file) return;
          setFileName(file.name);
          setCsv(await file.text());
        }}
        className="text-sm text-foreground-secondary"
      />
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => send(false)} disabled={!csv || busy}>Check the file</Button>
        <Button size="sm" onClick={() => send(true)} disabled={!preview || preview.accepted === 0 || !!preview.headerError || busy}>
          {preview ? `Import ${formatCount(preview.accepted)} rows` : "Import"}
        </Button>
      </div>
      {preview && (
        <div className="text-xs">
          {preview.headerError ? (
            <p role="alert" className="text-danger">{preview.headerError}</p>
          ) : (
            <>
              <p className="text-foreground">
                {formatCount(preview.accepted)} rows can be imported; {formatCount(preview.rejected)} cannot.
              </p>
              {preview.rejected > 0 && (
                <ul className="mt-1 max-h-40 overflow-y-auto rounded-md border border-border p-2 text-foreground-secondary">
                  {preview.rows.filter((r) => r.error).map((r) => (
                    <li key={r.line}>
                      Line {r.line}{r.email || r.name || r.domain ? ` (${r.email ?? r.name ?? r.domain})` : ""}: {r.error}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function ByHand({ listId, isPeople, onDone, onFail }: AddProps) {
  const [name, setName] = useState("");
  const [domain, setDomain] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  async function add() {
    setBusy(true);
    try {
      const r = await fetchJson<{ added: number }>(`/api/gtm/lists/${encodeURIComponent(listId)}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(isPeople ? { source: "manual", email } : { source: "manual", name, domain }),
      });
      onDone(r.added ? "Added." : "Already on the list.");
      setName("");
      setDomain("");
      setEmail("");
    } catch (e) {
      onFail(e, "Could not reach the server. Nothing was added.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-end gap-3">
      {isPeople ? (
        <div>
          <Label htmlFor="m-email">HubSpot contact email</Label>
          <Input id="m-email" value={email} onChange={(e) => setEmail(e.target.value)} className="mt-1 w-72" />
        </div>
      ) : (
        <>
          <div>
            <Label htmlFor="m-name">Company name</Label>
            <Input id="m-name" value={name} onChange={(e) => setName(e.target.value)} className="mt-1 w-64" />
          </div>
          <div>
            <Label htmlFor="m-domain">Domain</Label>
            <Input id="m-domain" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="example.org" className="mt-1 w-48" />
          </div>
        </>
      )}
      <Button size="sm" onClick={add} disabled={busy || (isPeople ? !email.trim() : !name.trim() && !domain.trim())}>{busy ? "Adding…" : "Add"}</Button>
    </div>
  );
}

function DeleteList({ listId, name, monitors }: { listId: string; name: string; monitors: string[] }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function remove() {
    try {
      await fetchJson(`/api/gtm/lists/${encodeURIComponent(listId)}`, { method: "DELETE" });
      window.location.assign("/gtm/lists");
    } catch (e) {
      setError(e instanceof FetchJsonError ? e.message : "Could not reach the server. The list was not deleted.");
      setConfirming(false);
    }
  }
  return (
    <span className="flex items-center gap-2">
      {confirming ? (
        <>
          <span className="text-xs text-foreground-secondary">
            Delete “{name}” and all its members?
            {monitors.length > 0 && ` This also stops and deletes its ${monitors.length === 1 ? "monitor" : "monitors"}: ${monitors.join(", ")}.`}
          </span>
          <Button size="sm" variant="outline" onClick={remove}>Confirm delete</Button>
          <Button size="sm" variant="outline" onClick={() => setConfirming(false)}>Cancel</Button>
        </>
      ) : (
        <Button size="sm" variant="outline" onClick={() => setConfirming(true)}>Delete list</Button>
      )}
      {error && <span role="alert" className="text-xs text-danger">{error}</span>}
    </span>
  );
}
