"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorState } from "@/components/error-state";
import { FetchJsonError, fetchJson } from "@/lib/fetch-json";

interface Owner { id: string; name: string; hasEmail: boolean }
interface RoutingView {
  timezone: string;
  poolOwnerIds: string[];
  emailOffOwnerIds: string[];
  deadlineDays: Record<string, number>;
  effectiveDeadlines: Record<string, number>;
  owners: Owner[];
}

const DEADLINE_LABELS: Record<string, string> = {
  person_moved_new_prospect: "Buyer moved to a new prospect",
  person_moved: "Buyer moved to an existing account",
  title_changed: "Title changed",
  new_target_person: "New person at a target account",
  new_target_people_count: "New people at a target account (count only)",
  deal_contact_left: "Contact left an open deal",
};

/**
 * Signal routing settings: deadlines in business days per signal type, the timezone
 * they are counted in, the round-robin pool for signals with no reachable owner, and owners who
 * should not be emailed. Everyone can read it; only an admin can save (the API enforces this).
 */
export function RoutingSettingsPanel({ onSaved }: { onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<RoutingView | null>(null);
  const [draft, setDraft] = useState<{ timezone: string; deadlines: Record<string, string>; pool: string[]; emailOff: string[] } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setLoadError(null);
    fetchJson<RoutingView>("/api/gtm/routing")
      .then((v) => {
        setView(v);
        setDraft({
          timezone: v.timezone,
          deadlines: Object.fromEntries(Object.entries(v.effectiveDeadlines).map(([k, n]) => [k, String(n)])),
          pool: v.poolOwnerIds,
          emailOff: v.emailOffOwnerIds,
        });
      })
      .catch((e: unknown) => setLoadError(e instanceof Error ? e.message : "Failed to load routing settings"));
  }, []);

  useEffect(() => {
    if (open && !view) load();
  }, [open, view, load]);

  const toggle = (key: "pool" | "emailOff", id: string) =>
    setDraft((d) => (d ? { ...d, [key]: d[key].includes(id) ? d[key].filter((x) => x !== id) : [...d[key], id] } : d));

  const save = async () => {
    if (!draft || !view) return;
    setBusy(true);
    setSaveError(null);
    try {
      const deadlineDays = Object.fromEntries(
        Object.entries(draft.deadlines).filter(([k, v]) => Number(v) !== view.effectiveDeadlines[k] || k in view.deadlineDays).map(([k, v]) => [k, Number(v)])
      );
      const next = await fetchJson<RoutingView>("/api/gtm/routing", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timezone: draft.timezone.trim(), deadlineDays, poolOwnerIds: draft.pool, emailOffOwnerIds: draft.emailOff }),
      });
      setView(next);
      onSaved();
    } catch (e) {
      setSaveError(e instanceof FetchJsonError ? e.message : "Could not reach the server. Nothing was saved.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="rounded-md border border-border p-4" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="cursor-pointer text-sm font-medium text-foreground">Routing settings: deadlines, timezone, round-robin pool and email opt-outs</summary>
      <div className="mt-4 space-y-5">
        {loadError ? (
          <ErrorState title="Could not load routing settings" message={loadError} onRetry={load} />
        ) : !view || !draft ? (
          <p className="text-sm text-foreground-secondary">Loading routing settings…</p>
        ) : (
          <>
            <p className="text-sm text-foreground-secondary">
              Signals go to the HubSpot owner of the deal (for deal signals), the contact, or the company, in that order. When that owner is no longer active in HubSpot or has no email address, the signal goes to the round-robin pool below. Changes apply to signals created after you save.
            </p>
            <label className="block text-xs text-foreground-secondary">
              Timezone the business days are counted in
              <Input aria-label="Routing timezone" className="mt-1 max-w-xs" value={draft.timezone} onChange={(e) => setDraft({ ...draft, timezone: e.target.value })} />
            </label>
            <fieldset className="space-y-2">
              <legend className="text-xs text-foreground-secondary">Business days to act, per signal type</legend>
              {Object.keys(view.effectiveDeadlines).map((k) => (
                <label key={k} className="flex items-center gap-3 text-sm text-foreground">
                  <Input
                    aria-label={`Deadline for ${DEADLINE_LABELS[k] ?? k}`}
                    type="number"
                    min={1}
                    max={30}
                    className="w-20"
                    value={draft.deadlines[k] ?? ""}
                    onChange={(e) => setDraft({ ...draft, deadlines: { ...draft.deadlines, [k]: e.target.value } })}
                  />
                  {DEADLINE_LABELS[k] ?? k}
                </label>
              ))}
            </fieldset>
            <fieldset className="space-y-1">
              <legend className="text-xs text-foreground-secondary">Round-robin pool for signals with no reachable owner</legend>
              {view.owners.length === 0 && <p className="text-sm text-foreground-secondary">No HubSpot owners are cached yet. Sync HubSpot to load them.</p>}
              {view.owners.map((o) => (
                <label key={o.id} className="flex items-center gap-2 text-sm text-foreground">
                  <input type="checkbox" checked={draft.pool.includes(o.id)} disabled={!o.hasEmail} onChange={() => toggle("pool", o.id)} />
                  {o.name}
                  {!o.hasEmail && <span className="text-xs text-foreground-secondary">(no email address in HubSpot, so cannot be in the pool)</span>}
                </label>
              ))}
            </fieldset>
            <fieldset className="space-y-1">
              <legend className="text-xs text-foreground-secondary">Owners who should not be emailed (they still receive assignments)</legend>
              {view.owners.map((o) => (
                <label key={o.id} className="flex items-center gap-2 text-sm text-foreground">
                  <input type="checkbox" checked={draft.emailOff.includes(o.id)} onChange={() => toggle("emailOff", o.id)} />
                  {o.name}
                </label>
              ))}
            </fieldset>
            <div className="flex items-center gap-3">
              <Button size="sm" disabled={busy} onClick={save}>Save the routing settings</Button>
              <span className="text-xs text-foreground-secondary">Only an admin can save.</span>
            </div>
            {saveError && <p role="alert" className="text-sm text-danger">{saveError}</p>}
          </>
        )}
      </div>
    </details>
  );
}
