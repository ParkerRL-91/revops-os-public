"use client";

import { useState } from "react";
import Link from "next/link";
import { Play as PlayIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

interface SearchEstimate {
  maxAccounts: number;
  searchCreditCeiling: number;
  cap: number | null;
  remaining: number | null;
}

const credits = (n: number) => `${n.toLocaleString()} credit${n === 1 ? "" : "s"}`;

/**
 * Starts a run of a play. Finding accounts uses Apollo Organization Search, billed per
 * page, so the user sees the most it can cost and confirms before anything is spent.
 * The confirmed ceiling travels with the request and the server enforces it.
 * Enrichment is confirmed separately, on the run page.
 */
export function RunPlayButton({ playId, sourceReady }: { playId: string; sourceReady: boolean | null }) {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState("25");
  const [estimate, setEstimate] = useState<SearchEstimate | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);

  if (sourceReady === false) {
    return (
      <div className="flex flex-col items-end gap-1 text-xs">
        <Button size="sm" variant="outline" disabled>
          <PlayIcon className="mr-1.5 h-3.5 w-3.5" /> Run this play
        </Button>
        <Link href="/gtm/sources" className="text-accent hover:underline">
          Connect Apollo on Sources and credits to run plays
        </Link>
      </div>
    );
  }

  const reset = () => {
    setEstimate(null);
    setError(null);
    setActiveRunId(null);
  };

  const price = async () => {
    const n = Number(count);
    if (!Number.isInteger(n) || n < 1) {
      setError("Enter how many accounts to look for, as a whole number of at least 1.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/gtm/plays/${encodeURIComponent(playId)}/runs?maxAccounts=${n}`);
      const body = (await res.json().catch(() => null)) as (SearchEstimate & { error?: string }) | null;
      if (!res.ok || typeof body?.searchCreditCeiling !== "number") {
        throw new Error(body?.error ?? `Could not price the search (HTTP ${res.status})`);
      }
      setEstimate(body);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not price the search.");
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    if (!estimate) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/gtm/plays/${encodeURIComponent(playId)}/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ maxAccounts: estimate.maxAccounts, confirmedSearchCredits: estimate.searchCreditCeiling }),
      });
      const body = (await res.json().catch(() => null)) as { runId?: string; error?: string; activeRunId?: string } | null;
      if (body?.activeRunId) setActiveRunId(body.activeRunId);
      if (!res.ok || !body?.runId) throw new Error(body?.error ?? `The run did not start (HTTP ${res.status})`);
      window.location.assign(`/gtm/runs/${body.runId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The run did not start.");
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <PlayIcon className="mr-1.5 h-3.5 w-3.5" /> Run this play
      </Button>
    );
  }

  const overCap = estimate !== null && estimate.remaining !== null && estimate.searchCreditCeiling > estimate.remaining;

  return (
    <div className="w-72 space-y-2 rounded-md border border-border p-3 text-xs">
      <label className="block text-foreground-secondary">
        How many accounts to look for
        <Input
          aria-label="How many accounts to look for"
          value={count}
          onChange={(e) => {
            setCount(e.target.value);
            reset();
          }}
          className="mt-1 h-8"
          inputMode="numeric"
        />
      </label>
      {estimate ? (
        <div className="space-y-1 rounded-md bg-background-tertiary p-2 text-foreground-secondary">
          <p>
            Finding up to {estimate.maxAccounts.toLocaleString()} accounts costs at most{" "}
            <span className="font-medium text-foreground">{credits(estimate.searchCreditCeiling)}</span> of Apollo search.
            A page with no results is not billed.
          </p>
          <p>
            {estimate.remaining === null
              ? "No monthly cap is set."
              : `${credits(estimate.remaining)} left this month${estimate.cap !== null ? ` of ${credits(estimate.cap)}` : ""}.`}
          </p>
          <p>Enrichment is priced and confirmed separately, after you have seen the accounts.</p>
        </div>
      ) : (
        <p className="text-foreground-secondary">See the search cost before anything is spent.</p>
      )}
      <div className="flex gap-2">
        {estimate ? (
          <Button size="sm" onClick={start} disabled={busy || overCap}>
            {busy ? "Finding accounts…" : `Spend up to ${credits(estimate.searchCreditCeiling)} and find accounts`}
          </Button>
        ) : (
          <Button size="sm" onClick={price} disabled={busy}>
            {busy ? "Pricing…" : "Show the search cost"}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setOpen(false);
            reset();
          }}
          disabled={busy}
        >
          Cancel
        </Button>
      </div>
      {overCap && <p role="alert" className="text-danger">This would go over the monthly cap. Raise the cap on Sources and credits or look for fewer accounts.</p>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      {activeRunId && (
        <Link href={`/gtm/runs/${activeRunId}`} className="block text-accent hover:underline">
          Open the active run
        </Link>
      )}
    </div>
  );
}
