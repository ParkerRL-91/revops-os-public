"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ListChecks } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { FetchJsonError, fetchJson } from "@/lib/fetch-json";
import { formatCount } from "@/lib/format";
import { BuyerMonitorCard } from "@/components/gtm/buyer-monitor-card";

interface ListSummary { id: string; kind: "account" | "person"; name: string; description: string | null; members: number; createdAt: string }

export default function GtmListsPage() {
  const [lists, setLists] = useState<ListSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"account" | "person">("account");
  const [saving, setSaving] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchJson<{ lists: ListSummary[] }>("/api/gtm/lists")
      .then((b) => !cancelled && (setLists(b.lists), setError(null)))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "Failed to load lists"));
    return () => {
      cancelled = true;
    };
  }, [reload]);

  const create = useCallback(async () => {
    setSaving(true);
    setCreateError(null);
    try {
      const { id } = await fetchJson<{ id: string }>("/api/gtm/lists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, name }),
      });
      window.location.assign(`/gtm/lists/${id}`);
    } catch (e) {
      setCreateError(e instanceof FetchJsonError ? e.message : "Could not reach the server. The list was not created.");
      setSaving(false);
    }
  }, [kind, name]);

  if (error && !lists) return <ErrorState title="Could not load lists" message={error} onRetry={() => setReload((k) => k + 1)} />;
  if (!lists) return <p className="text-sm text-foreground-secondary">Loading lists…</p>;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">Lists</h1>
        <p className="mt-1 text-sm text-foreground-secondary">
          Saved lists of accounts or people, matched against HubSpot. Building a list uses no credits; monitors watch lists for changes.
        </p>
      </div>

      <BuyerMonitorCard />

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Create a list</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-3">
          <div>
            <Label htmlFor="list-name">Name</Label>
            <Input id="list-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Fintech target accounts" className="mt-1 w-72" />
          </div>
          <div>
            <Label htmlFor="list-kind">Holds</Label>
            <select id="list-kind" value={kind} onChange={(e) => setKind(e.target.value as "account" | "person")} className="mt-1 block h-9 rounded-md border border-border bg-surface px-2 text-sm text-foreground">
              <option value="account">Accounts</option>
              <option value="person">People (HubSpot contacts)</option>
            </select>
          </div>
          <Button size="sm" onClick={create} disabled={saving || !name.trim()}>
            {saving ? "Creating…" : "Create list"}
          </Button>
          {createError && <p role="alert" className="w-full text-xs text-danger">{createError}</p>}
        </CardContent>
      </Card>

      {lists.length === 0 ? (
        <EmptyState
          icon={<ListChecks className="h-7 w-7 text-success" />}
          title="No lists yet"
          description="Create a list above, then add accounts or people from HubSpot, a CSV file, a GTM run or by hand."
          actionLabel=""
        />
      ) : (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead className="border-b border-border bg-background-secondary text-left text-xs uppercase tracking-wide text-foreground-secondary">
                <tr><th className="px-4 py-2">List</th><th>Holds</th><th className="pr-4 text-right">Members</th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {lists.map((l) => (
                  <tr key={l.id}>
                    <td className="px-4 py-2">
                      <Link href={`/gtm/lists/${l.id}`} className="font-medium text-foreground hover:underline">{l.name}</Link>
                      {l.description && <p className="text-xs text-foreground-secondary">{l.description}</p>}
                    </td>
                    <td className="text-foreground-secondary">{l.kind === "account" ? "Accounts" : "People"}</td>
                    <td className="pr-4 text-right text-foreground">{formatCount(l.members)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
