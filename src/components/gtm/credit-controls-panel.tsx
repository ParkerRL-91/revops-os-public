"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import { Coins } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ErrorState } from "@/components/error-state";
import { FetchJsonError, fetchJson } from "@/lib/fetch-json";
import { formatMoney } from "@/lib/format";

/** Credits are usually whole but can be fractional; never round them out of footing. */
const formatCount = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

interface Policy { monthlyCap: number | null; creditPrice: number | null; priceCurrency: string | null }
interface Line { scopeType: string | null; scopeId: string | null; label: string; credits: number }
interface Budget { id: string; name: string | null; monthlyBudget: number; used: number; exhausted: boolean; resetsAt: string; scopeType: string }
interface Accuracy { operation: string; settlements: number; estimated: number; actual: number; ratio: number | null }
interface Entry { id: string; createdAt: string; entryType: string; operation: string | null; estimated: number | null; actual: number | null; estimateVerified: boolean | null }
interface CreditsBody {
  policy: Policy;
  balance: { used: number; cap: number | null; remaining: number | null; balanceReported: number | null };
  breakdown: { periodStart: string; periodEnd: string; total: number; lines: Line[] };
  budgets: Budget[];
  accuracy: Accuracy[];
}

const day = (iso: string) => iso.slice(0, 10);
/** periodEnd is the exclusive start of next month; the last day of this one is the day before. */
const lastDay = (iso: string) => new Date(new Date(iso).getTime() - 86_400_000).toISOString().slice(0, 10);
const lineKey = (l: Pick<Line, "scopeType" | "scopeId">) => `${l.scopeType ?? ""}:${l.scopeId ?? ""}`;

/** Sources and credits → credit controls: the cap, spend by source, budgets, accuracy. */
export function CreditControlsPanel() {
  const [data, setData] = useState<CreditsBody | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetchJson<CreditsBody>("/api/gtm/credits")
      .then((b) => {
        if (!cancelled) {
          setData(b);
          setError(null);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed to load the credit position");
      });
    return () => {
      cancelled = true;
    };
  }, [reload]);

  const refresh = useCallback(() => setReload((k) => k + 1), []);

  if (error && !data) return <ErrorState title="Could not load the credit position" message={error} onRetry={refresh} />;
  if (!data) return <p className="text-sm text-foreground-secondary">Loading credit controls…</p>;

  const { policy, balance, breakdown, budgets, accuracy } = data;
  const money = (credits: number) =>
    policy.creditPrice !== null && policy.priceCurrency ? formatMoney(credits * policy.creditPrice, policy.priceCurrency, { maximumFractionDigits: 2 }) : null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Coins className="h-4 w-4 text-success" />
          Credit controls
        </CardTitle>
        <p className="text-xs text-foreground-secondary">
          This month runs {day(breakdown.periodStart)} to {lastDay(breakdown.periodEnd)} (UTC calendar month). Usage and budgets reset on{" "}
          {day(breakdown.periodEnd)}.
        </p>
      </CardHeader>
      <CardContent className="space-y-5 text-sm">
        {policy.monthlyCap === null && (
          <p role="alert" className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
            No monthly cap is set, so every paid action (enrichment, paid monitor checks, contact reveals) is blocked. Set a cap to allow spending up to it.
          </p>
        )}

        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <p className="text-xs text-foreground-secondary">Used or reserved this month</p>
            <p className="text-lg font-semibold text-foreground">{formatCount(balance.used)}</p>
            {money(balance.used) && <p className="text-xs text-foreground-secondary">≈ {money(balance.used)} at the price you entered</p>}
          </div>
          <div>
            <p className="text-xs text-foreground-secondary">Monthly cap</p>
            <p className="text-lg font-semibold text-foreground">{balance.cap === null ? "Not set" : formatCount(balance.cap)}</p>
          </div>
          <div>
            <p className="text-xs text-foreground-secondary">Left this month</p>
            <p className="text-lg font-semibold text-foreground">{balance.remaining === null ? "—" : formatCount(balance.remaining)}</p>
            <p className="text-xs text-foreground-secondary">
              Apollo&apos;s own balance: {balance.balanceReported === null ? "not reported yet" : formatCount(balance.balanceReported)}
            </p>
          </div>
        </div>

        <CapEditor policy={policy} onSaved={refresh} />

        <SpendBreakdown lines={breakdown.lines} total={breakdown.total} money={money} />

        <div>
          <p className="mb-2 font-medium text-foreground">Budgets</p>
          {budgets.length === 0 ? (
            <p className="text-xs text-foreground-secondary">No budgets yet. Each paid monitor gets its own monthly budget when it is created.</p>
          ) : (
            <ul className="divide-y divide-border rounded-md border border-border">
              {budgets.map((b) => (
                <li key={b.id} className="flex items-center justify-between gap-3 px-3 py-2">
                  <span className="text-foreground">{b.name ?? b.scopeType}</span>
                  <span className="flex items-center gap-3 text-xs text-foreground-secondary">
                    {formatCount(b.used)} of {formatCount(b.monthlyBudget)} credits
                    {b.exhausted ? (
                      <Badge variant="outline" className="border-warning/30 bg-warning/10 text-warning">
                        Paused: budget reached, resumes {day(b.resetsAt)}
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="border-success/30 bg-success/10 text-success">Active</Badge>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <p className="mb-1 font-medium text-foreground">How estimates compare with what Apollo charged</p>
          {accuracy.length === 0 ? (
            <p className="text-xs text-foreground-secondary">Nothing has been charged yet. After the first paid action, each operation shows its estimate against the actual cost here.</p>
          ) : (
            <table className="w-full text-xs">
              <thead className="text-left text-foreground-secondary">
                <tr><th className="py-1">Operation</th><th>Settled</th><th>Estimated</th><th>Charged</th><th>Charged ÷ estimated</th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {accuracy.map((a) => (
                  <tr key={a.operation}>
                    <td className="py-1 text-foreground">{a.operation}</td>
                    <td>{formatCount(a.settlements)}</td>
                    <td>{formatCount(a.estimated)}</td>
                    <td>{formatCount(a.actual)}</td>
                    <td>{a.ratio === null ? "—" : `${Math.round(a.ratio * 100)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function CapEditor({ policy, onSaved }: { policy: Policy; onSaved: () => void }) {
  const [cap, setCap] = useState(policy.monthlyCap === null ? "" : String(policy.monthlyCap));
  const [price, setPrice] = useState(policy.creditPrice === null ? "" : String(policy.creditPrice));
  const [currency, setCurrency] = useState(policy.priceCurrency ?? "USD");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      await fetchJson("/api/gtm/credits/policy", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ monthlyCap: cap.trim() === "" ? null : Number(cap), creditPrice: price.trim() === "" ? null : Number(price), priceCurrency: currency }),
      });
      setMessage({ ok: true, text: "Saved. The cap applies to this month immediately." });
      onSaved();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof FetchJsonError ? e.message : "Could not reach the server. Nothing was saved." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <Label htmlFor="credit-cap">Monthly cap (credits)</Label>
          <Input id="credit-cap" inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} placeholder="e.g. 2000" className="mt-1 w-36" />
        </div>
        <div>
          <Label htmlFor="credit-price">Price per credit (optional)</Label>
          <Input id="credit-price" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="e.g. 0.05" className="mt-1 w-32" />
        </div>
        <div>
          <Label htmlFor="credit-currency">Currency</Label>
          <Input id="credit-currency" value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} maxLength={3} className="mt-1 w-20" />
        </div>
        <Button size="sm" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save cap"}</Button>
      </div>
      <p className="text-xs text-foreground-secondary">Clearing the cap blocks every paid action. Only admins can change it; every change is in the audit log.</p>
      {message && (
        <p role={message.ok ? "status" : "alert"} className={`text-xs ${message.ok ? "text-success" : "text-danger"}`}>{message.text}</p>
      )}
    </div>
  );
}

function SpendBreakdown({ lines, total, money }: { lines: Line[]; total: number; money: (c: number) => string | null }) {
  const [open, setOpen] = useState<string | null>(null);
  const [entries, setEntries] = useState<Record<string, Entry[] | { error: string }>>({});

  async function toggle(line: Line) {
    const key = lineKey(line);
    if (open === key) return setOpen(null);
    setOpen(key);
    if (entries[key]) return;
    const qs = new URLSearchParams({ scopeType: line.scopeType ?? "", scopeId: line.scopeId ?? "" });
    try {
      const body = await fetchJson<{ entries: Entry[] }>(`/api/gtm/credits/entries?${qs}`);
      setEntries((m) => ({ ...m, [key]: body.entries }));
    } catch (e) {
      setEntries((m) => ({ ...m, [key]: { error: e instanceof Error ? e.message : "Failed to load the ledger entries" } }));
    }
  }

  return (
    <div>
      <p className="mb-2 font-medium text-foreground">Where this month&apos;s credits went</p>
      {lines.length === 0 ? (
        <p className="text-xs text-foreground-secondary">Nothing has been spent or reserved this month.</p>
      ) : (
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-foreground-secondary">
            <tr><th className="py-1">Spent by</th><th className="text-right">Credits</th></tr>
          </thead>
          <tbody className="divide-y divide-border">
            {lines.map((line) => {
              const key = lineKey(line);
              const detail = entries[key];
              return (
                <Fragment key={key}>
                  <tr>
                    <td className="py-1.5">
                      <button type="button" className="text-left text-foreground hover:underline" aria-expanded={open === key} onClick={() => toggle(line)}>
                        {open === key ? "▾" : "▸"} {line.label}
                      </button>
                    </td>
                    <td className="text-right text-foreground">
                      {formatCount(line.credits)}
                      {money(line.credits) && <span className="ml-2 text-xs text-foreground-secondary">{money(line.credits)}</span>}
                    </td>
                  </tr>
                  {open === key && (
                    <tr>
                      <td colSpan={2} className="bg-background-secondary px-3 py-2 text-xs">
                        {!detail ? (
                          "Loading ledger entries…"
                        ) : "error" in detail ? (
                          <span role="alert" className="text-danger">{detail.error}</span>
                        ) : (
                          <table className="w-full">
                            <thead className="text-left text-foreground-secondary">
                              <tr><th>When (UTC)</th><th>Entry</th><th>Operation</th><th>Estimated</th><th>Charged</th></tr>
                            </thead>
                            <tbody>
                              {detail.map((e) => (
                                <tr key={e.id}>
                                  <td>{e.createdAt.slice(0, 16).replace("T", " ")}</td>
                                  <td>{e.entryType}</td>
                                  <td>{e.operation ?? "—"}</td>
                                  <td>{e.estimated === null ? "—" : formatCount(e.estimated)}{e.estimateVerified === false ? " (assumed rate)" : ""}</td>
                                  <td>{e.actual === null ? "—" : formatCount(e.actual)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            <tr className="font-medium">
              <td className="py-1.5 text-foreground">Total this month</td>
              <td className="text-right text-foreground">{formatCount(total)}</td>
            </tr>
          </tbody>
        </table>
      )}
    </div>
  );
}
