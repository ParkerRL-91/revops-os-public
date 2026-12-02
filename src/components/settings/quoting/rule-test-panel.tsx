"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { evaluate, validate } from "@/lib/quoting/rules/evaluate";
import type { RuleNode } from "@/lib/quoting/rules/types";
import { errorText, quotingFetch } from "./api";
import { formatAmount } from "./rule-sentence";
import { ErrorBox, Loading } from "./ui";

interface DealHit {
  dealId: string;
  dealName: string;
  amount: string | null;
}

interface PreviewLine {
  lineItemId: string | number;
  sku?: string;
  name?: string;
  quantity: number;
  listUnitPrice: number;
  computedUnitPrice: number;
  computedAmount: number;
  appliedRules: { ruleId: string; name: string; trace: string[] }[];
}
interface Preview {
  currency: string;
  lines: PreviewLine[];
  totals: { list: number; computed: number };
  errors: { ruleId: string; message: string }[];
}

export const DRAFT_RULE_ID = "draft";

// Engine trace endings for a rule that matched a line but did not change its price.
const NO_EFFECT = /skipped|not applied|already above floor/;

function DealSearch({ onPick }: { onPick: (deal: DealHit) => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<DealHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function search() {
    setBusy(true);
    setError(null);
    try {
      setHits((await quotingFetch<{ deals: DealHit[] }>(`deals/search?q=${encodeURIComponent(q.trim())}`)).deals);
    } catch (e) {
      setError(errorText(e));
      setHits(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim().length >= 2) void search();
        }}
      >
        <Input aria-label="Deal name" data-testid="rule-test-deal-query" className="w-72" placeholder="Type at least two letters of a deal name" value={q} onChange={(e) => setQ(e.target.value)} />
        <Button type="submit" size="sm" variant="outline" data-testid="rule-test-find" disabled={busy || q.trim().length < 2}>
          {busy ? "Searching..." : "Find deals"}
        </Button>
      </form>
      {error && <ErrorBox testId="rule-test-search-error">{error}</ErrorBox>}
      {hits && hits.length === 0 && <p className="text-xs text-foreground-muted" data-testid="rule-test-no-deals">No synced deal you can see matches that name.</p>}
      {hits && hits.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {hits.slice(0, 8).map((d) => (
            <Button key={d.dealId} size="sm" variant="outline" data-testid="rule-test-pick" onClick={() => onPick(d)}>
              Test on {d.dealName}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

function money(n: number, currency: string) {
  return formatAmount(n, currency);
}

/**
 * Prices a deal with the saved active rules plus this draft (and once without it), through the
 * existing read-only preview route, so the admin sees the draft's effect before saving.
 */
export function PricingRuleTest({ buildRules }: { buildRules: () => { withDraft: object[]; withoutDraft: object[] } | { error: string } }) {
  const [deal, setDeal] = useState<DealHit | null>(null);
  const [result, setResult] = useState<{ withDraft: Preview; withoutDraft: Preview } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(d: DealHit) {
    setDeal(d);
    setResult(null);
    setError(null);
    const rules = buildRules();
    if ("error" in rules) {
      setError(rules.error);
      return;
    }
    setBusy(true);
    try {
      const preview = (list: object[]) => quotingFetch<Preview>(`pricing/preview/${encodeURIComponent(d.dealId)}?rules=${encodeURIComponent(JSON.stringify(list))}`);
      const [withDraft, withoutDraft] = await Promise.all([preview(rules.withDraft), preview(rules.withoutDraft)]);
      setResult({ withDraft, withoutDraft });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const r = result?.withDraft;
  return (
    <div className="space-y-3">
      <DealSearch onPick={run} />
      {deal && <p className="text-xs text-foreground-secondary">Testing on {deal.dealName}. Nothing is written to HubSpot.</p>}
      {busy && <Loading what="the priced deal" />}
      {error && <ErrorBox testId="rule-test-error">{error}</ErrorBox>}
      {r && result && (
        <div className="space-y-2" data-testid="rule-test-result">
          {r.lines.length === 0 ? (
            <p className="text-sm text-foreground-secondary" data-testid="rule-test-no-lines">This deal has no line items, so there is nothing for a pricing rule to price.</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-left text-xs">
                <thead className="bg-surface-hover text-foreground-secondary">
                  <tr>
                    <th className="px-3 py-2">Line item</th>
                    <th className="px-3 py-2 text-right">Qty</th>
                    <th className="px-3 py-2 text-right">List unit</th>
                    <th className="px-3 py-2 text-right">Without this rule</th>
                    <th className="px-3 py-2 text-right">With this rule</th>
                    <th className="px-3 py-2">This rule on this line</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {r.lines.map((line, i) => {
                    const mine = line.appliedRules.find((a) => a.ruleId === DRAFT_RULE_ID);
                    const before = result.withoutDraft.lines[i];
                    return (
                      <tr key={String(line.lineItemId)} data-testid="rule-test-line">
                        <td className="px-3 py-2">
                          <span className="text-foreground">{line.name || "Unnamed line"}</span>
                          {line.sku && <span className="block font-mono text-foreground-muted">{line.sku}</span>}
                        </td>
                        <td className="px-3 py-2 text-right">{line.quantity}</td>
                        <td className="px-3 py-2 text-right">{money(line.listUnitPrice, r.currency)}</td>
                        <td className="px-3 py-2 text-right">{before ? money(before.computedAmount, r.currency) : "-"}</td>
                        <td className="px-3 py-2 text-right font-medium text-foreground" data-testid="rule-test-with">{money(line.computedAmount, r.currency)}</td>
                        <td className="px-3 py-2" data-testid="rule-test-effect">
                          {mine ? (
                            <>
                              {NO_EFFECT.test(mine.trace[mine.trace.length - 1] ?? "") ? <Badge variant="warning">Matches, no effect</Badge> : <Badge variant="success">Applies</Badge>}
                              <span className="mt-1 block font-mono text-[11px] text-foreground-muted">{mine.trace[mine.trace.length - 1]}</span>
                            </>
                          ) : (
                            <Badge variant="secondary">Does not apply</Badge>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-sm text-foreground" data-testid="rule-test-total">
            The deal totals {money(result.withoutDraft.totals.computed, r.currency)} without this rule and {money(r.totals.computed, r.currency)} with it, against a list total of {money(r.totals.list, r.currency)}.
          </p>
          {r.errors.length > 0 && <ErrorBox>{r.errors.map((e) => `${e.ruleId === DRAFT_RULE_ID ? "This rule" : `Rule ${e.ruleId}`}: ${e.message}`).join(" ")}</ErrorBox>}
        </div>
      )}
    </div>
  );
}

interface DealContext {
  deal: Record<string, unknown>;
  company: Record<string, unknown>;
  lineItems: Record<string, unknown>[];
}

/** Evaluates a draft section rule against a live deal in the browser, with the same evaluate() the quote uses. */
export function SectionRuleTest({ rule, defaultOn }: { rule: { node: RuleNode | null } | { error: string }; defaultOn: boolean }) {
  const [deal, setDeal] = useState<DealHit | null>(null);
  const [outcome, setOutcome] = useState<{ included: boolean; why: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(d: DealHit) {
    setDeal(d);
    setOutcome(null);
    setError(null);
    if ("error" in rule) {
      setError(rule.error);
      return;
    }
    setBusy(true);
    try {
      const ctx = await quotingFetch<DealContext>(`context/${encodeURIComponent(d.dealId)}`);
      if (rule.node === null) {
        setOutcome({ included: defaultOn, why: [defaultOn ? "No rule, and the section is on by default." : "No rule, and the section is off by default."] });
      } else {
        const check = validate(rule.node);
        if (!check.valid) throw new Error(`The rule is not valid yet: ${check.errors.join("; ")}`);
        const res = evaluate(rule.node, { deal: ctx.deal, company: ctx.company, lineItems: ctx.lineItems as never });
        setOutcome({ included: res.matched, why: res.trace });
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <DealSearch onPick={run} />
      {busy && <Loading what="the deal" />}
      {error && <ErrorBox>{error}</ErrorBox>}
      {deal && outcome && (
        <div className="space-y-1">
          <p className="text-sm text-foreground">
            {outcome.included ? `This section would be added to a quote for ${deal.dealName}.` : `This section would not be added to a quote for ${deal.dealName}.`}
          </p>
          <ul className="space-y-0.5 font-mono text-[11px] text-foreground-muted">
            {outcome.why.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
