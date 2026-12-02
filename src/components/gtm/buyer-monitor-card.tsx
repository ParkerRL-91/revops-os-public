"use client";

import { useEffect, useState } from "react";
import { UserRoundSearch } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CreditEstimate } from "@/components/gtm/credit-estimate";
import { FetchJsonError, fetchJson } from "@/lib/fetch-json";
import { formatCount } from "@/lib/format";
import type { CreditEstimate as Estimate } from "@/lib/gtm/providers/types";

interface Preview {
  allBuyers: number;
  withTitles: number;
  titleFilterApplied: boolean;
  afterTitleFilter: number;
  afterRecencyFilter: number;
  selected: number;
  perCheck: Estimate;
  perMonthMax: number;
  note: string | null;
  defaultKeywords: string[];
}
const SELECT = "mt-1 block h-9 rounded-md border border-border bg-surface px-2 text-sm text-foreground";

/** "Monitor our buyers": the contacts on won deals, watched for job moves. */
export function BuyerMonitorCard() {
  const [years, setYears] = useState("2");
  const [keywords, setKeywords] = useState("director, head, lead, manager, chief, vp, vice president");
  const [cadence, setCadence] = useState("monthly");
  const [budget, setBudget] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string; href?: string } | null>(null);

  useEffect(() => {
    const qs = new URLSearchParams({ wonWithinYears: years, titleKeywords: keywords, cadence });
    let cancelled = false;
    fetchJson<Preview>(`/api/gtm/monitors/buyers?${qs}`)
      .then((p) => !cancelled && (setPreview(p), setPreviewError(null)))
      .catch((e: unknown) => !cancelled && setPreviewError(e instanceof Error ? e.message : "Failed to preview"));
    return () => {
      cancelled = true;
    };
  }, [years, keywords, cadence]);

  async function create() {
    setBusy(true);
    setMessage(null);
    try {
      const r = await fetchJson<{ listId: string; members: number }>("/api/gtm/monitors/buyers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wonWithinYears: years, titleKeywords: keywords, cadence, monthlyBudget: budget }),
      });
      setMessage({ ok: true, text: `Watching ${formatCount(r.members)} buyers. The first check records where they work now.`, href: `/gtm/lists/${r.listId}` });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof FetchJsonError ? e.message : "Could not reach the server. Nothing was created." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <UserRoundSearch className="h-4 w-4 text-success" />
          Monitor our buyers
        </CardTitle>
        <p className="text-xs text-foreground-secondary">
          Watches the contacts on your closed-won deals and tells you when one moves to a new organization: a warm introduction at a new prospect.
          Each check costs about 1 credit per person.
        </p>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <Label htmlFor="b-years">Deals won within</Label>
            <select id="b-years" className={SELECT} value={years} onChange={(e) => setYears(e.target.value)}>
              <option value="1">1 year</option>
              <option value="2">2 years</option>
              <option value="3">3 years</option>
              <option value="0">Any time</option>
            </select>
          </div>
          <div>
            <Label htmlFor="b-titles">Job titles containing</Label>
            <Input id="b-titles" value={keywords} onChange={(e) => setKeywords(e.target.value)} className="mt-1 w-80" />
          </div>
          <div>
            <Label htmlFor="b-cadence">How often</Label>
            <select id="b-cadence" className={SELECT} value={cadence} onChange={(e) => setCadence(e.target.value)}>
              <option value="monthly">Monthly</option>
              <option value="weekly">Weekly</option>
            </select>
          </div>
          <div>
            <Label htmlFor="b-budget">Monthly credit budget</Label>
            <Input id="b-budget" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="e.g. 400" className="mt-1 w-32" />
          </div>
          <Button size="sm" onClick={create} disabled={busy || budget.trim() === "" || !preview || preview.selected === 0}>
            {busy ? "Creating…" : "Monitor these buyers"}
          </Button>
        </div>
        {previewError && <p role="alert" className="text-xs text-danger">Could not preview the buyer list ({previewError}).</p>}
        {preview && (
          <div className="space-y-1 text-xs">
            <p className="text-foreground-secondary">
              {formatCount(preview.allBuyers)} contacts are on won deals
              {preview.titleFilterApplied ? `; ${formatCount(preview.afterTitleFilter)} match the job titles` : ""}
              ; {formatCount(preview.afterRecencyFilter)} are on deals won in that period; {formatCount(preview.selected)} have an email Apollo can match.
            </p>
            {preview.note && <p className="text-warning">{preview.note}</p>}
            <CreditEstimate estimate={preview.perCheck} />
            <p className="text-foreground">
              At this cadence: up to <span className="font-semibold">{formatCount(preview.perMonthMax)} credits a month</span>, never more than the budget.
            </p>
          </div>
        )}
        {message && (
          <p role={message.ok ? "status" : "alert"} className={`text-xs ${message.ok ? "text-success" : "text-danger"}`}>
            {message.text} {message.href && <a href={message.href} className="underline">Open the list</a>}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
