"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { errorText, quotingFetch, useLoad } from "./api";
import { ErrorBox, Loading, Panel, SavedNote } from "./ui";

interface Claim {
  id: string;
  buildId: string;
  dealId: string;
  status: string;
  quoteId: string | null;
  ageMinutes: number;
  stuck: boolean;
}
interface ClaimsPayload {
  claims: Claim[];
  stuckCount: number;
  thresholdMinutes: number;
}

export function formatAge(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export function ClaimsPage() {
  const { data, error, reload } = useLoad(() => quotingFetch<ClaimsPayload>("claims"));
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function release(c: Claim) {
    const warning = c.quoteId ? `A HubSpot quote (${c.quoteId}) was recorded for this build. Verify and delete that draft in HubSpot before releasing; it is not deleted automatically.\n\n` : "";
    if (!window.confirm(`${warning}Release build ${c.buildId} on deal ${c.dealId}? This marks the claim FAILED so its build can be retried.`)) return;
    setProblem(null);
    setNote(null);
    try {
      const res = await quotingFetch<{ warning: string | null }>(`claims/${c.id}/release`, { method: "POST" });
      setNote(res.warning ?? `Build ${c.buildId} released.`);
      reload();
    } catch (e) {
      setProblem(errorText(e));
    }
  }

  return (
    <Panel title="Build claims" description={data ? `A claim that stays pending longer than ${data.thresholdMinutes} minutes is stuck. Releasing it lets the rep retry the build; HubSpot is never changed.` : "Quote builds that are pending, created or failed."}>
      {(error || problem) && <ErrorBox>{error ?? problem}</ErrorBox>}
      {note && <SavedNote>{note}</SavedNote>}
      {!data && !error && <Loading what="build claims" />}
      {data && data.claims.length === 0 && <p className="text-sm text-foreground-secondary">No build claims exist. A claim appears when a rep starts building a quote in HubSpot.</p>}
      {data && data.claims.length > 0 && (
        <div className="divide-y divide-border rounded-lg border border-border">
          {data.claims.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">Deal {c.dealId}</p>
                <p className="truncate text-xs text-foreground-muted">
                  Build {c.buildId} | {formatAge(c.ageMinutes)} old
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant={c.status === "CREATED" ? "success" : c.status === "FAILED" ? "destructive" : c.stuck ? "warning" : "secondary"}>{c.stuck ? "Stuck" : c.status}</Badge>
                {c.stuck && (
                  <Button size="sm" variant="outline" onClick={() => release(c)}>
                    Release claim
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
