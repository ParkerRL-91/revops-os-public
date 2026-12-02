"use client";

import { useMemo, useState } from "react";
import { Plus, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { validatePricingRule } from "@/lib/quoting/rules/pricing";
import type { PricingRule as PricingDocument } from "@/lib/quoting/rules/types";
import { errorText, quotingFetch, useLoad } from "./api";
import { ConditionBuilder, useFieldCatalog } from "./condition-builder";
import { PAGE_GUIDES, PageGuide } from "./page-guide";
import { PricingGuide } from "@/components/quoting/pricing-guide";
import { PRICING_TEMPLATES } from "./pricing-templates";
import { describePricingRule } from "./rule-sentence";
import { DRAFT_RULE_ID, PricingRuleTest } from "./rule-test-panel";
import {
  ACTION_GUIDANCE,
  ACTION_KEYS,
  APPLIES_GUIDANCE,
  APPLIES_KEYS,
  buildDocument,
  emptyForm,
  parseDocument,
  type ActionKey,
  type AppliesKey,
  type MoneyRow,
  type Guidance,
  type PricingForm,
} from "./pricing-form";
import { Check2, ErrorBox, Field, Loading, Panel, SavedNote, Select, TextArea } from "./ui";

export interface PricingRule {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  priority: number;
  isBuiltin: boolean;
  ruleJson: Record<string, unknown> | null;
}

export function MoneyEditor({ rows, onChange, label }: { rows: MoneyRow[]; onChange: (rows: MoneyRow[]) => void; label: string }) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium text-foreground-secondary">{label}</p>
      {rows.map((row, i) => (
        <div key={i} className="flex items-center gap-2">
          <Input aria-label={`${label} currency ${i + 1}`} data-testid="rule-money-currency" className="w-24 uppercase" maxLength={3} placeholder="USD" value={row.currency} onChange={(e) => onChange(rows.map((r, j) => (j === i ? { ...r, currency: e.target.value.toUpperCase() } : r)))} />
          <Input aria-label={`${label} amount ${i + 1}`} data-testid="rule-money-amount" className="w-40" type="number" min={0} step="any" placeholder="0.00" value={row.amount} onChange={(e) => onChange(rows.map((r, j) => (j === i ? { ...r, amount: e.target.value } : r)))} />
          {rows.length > 1 && (
            <Button size="icon" variant="ghost" aria-label={`Remove currency ${i + 1}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}>
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
      ))}
      <Button size="sm" variant="outline" data-testid="rule-add-currency" onClick={() => onChange([...rows, { currency: "", amount: "" }])}>
        Add a currency
      </Button>
    </div>
  );
}

export function RuleAmountFields({ form, patch }: { form: PricingForm; patch: (p: Partial<PricingForm>) => void }) {
  const isTier = form.actionKey.startsWith("tiered");
  const usesMoney = !isTier && form.actionKey !== "discount-percent";
  return (
    <>
      {usesMoney && <MoneyEditor label={form.actionKey.startsWith("minimum") ? "Minimum amount" : form.actionKey === "discount-amount" ? "Discount amount" : form.actionKey === "perUnit" ? "Unit price" : "Flat price"} rows={form.money} onChange={(money) => patch({ money })} />}
      {form.actionKey === "discount-percent" && (
        <Field label="Discount percent" hint="From 0 to 100.">
          <Input type="number" min={0} max={100} step="any" data-testid="rule-percent" className="w-40" value={form.percent} onChange={(e) => patch({ percent: e.target.value })} />
        </Field>
      )}
      {isTier && (
        <div className="space-y-3">
          {form.tiers.map((tier, i) => {
            const last = i === form.tiers.length - 1;
            const from = i === 0 ? 1 : Number(form.tiers[i - 1].upTo) + 1;
            return (
              <div key={i} className="space-y-2 rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-sm font-medium text-foreground">Tier {i + 1}</span>
                  {last ? (
                    <span className="text-xs text-foreground-muted">{Number.isFinite(from) ? `From unit ${from} and above` : "Everything above the previous tier"}</span>
                  ) : (
                    <Input aria-label={`Tier ${i + 1} up to`} data-testid="rule-tier-upto" className="w-40" type="number" min={1} placeholder="Up to quantity" value={tier.upTo} onChange={(e) => patch({ tiers: form.tiers.map((t, j) => (j === i ? { ...t, upTo: e.target.value } : t)) })} />
                  )}
                  {form.actionKey === "tiered-block" && <Input aria-label={`Tier ${i + 1} block size`} data-testid="rule-tier-block-size" className="w-40" type="number" min={1} placeholder="Block size" value={tier.blockSize} onChange={(e) => patch({ tiers: form.tiers.map((t, j) => (j === i ? { ...t, blockSize: e.target.value } : t)) })} />}
                  {form.tiers.length > 1 && (
                    <Button size="icon" variant="ghost" aria-label={`Remove tier ${i + 1}`} onClick={() => patch({ tiers: form.tiers.filter((_, j) => j !== i) })}>
                      <X className="h-4 w-4" />
                    </Button>
                  )}
                </div>
                <MoneyEditor label={form.actionKey === "tiered-block" ? `Tier ${i + 1} block price` : `Tier ${i + 1} unit price`} rows={tier.money} onChange={(money) => patch({ tiers: form.tiers.map((t, j) => (j === i ? { ...t, money } : t)) })} />
              </div>
            );
          })}
          <Button size="sm" variant="outline" data-testid="rule-add-tier" onClick={() => patch({ tiers: [...form.tiers, { upTo: "", money: [{ currency: form.tiers[0]?.money[0]?.currency || "USD", amount: "" }], blockSize: "" }] })}>
            <Plus className="mr-1 h-4 w-4" />
            Add a tier
          </Button>
        </div>
      )}
    </>
  );
}

export function Help({ g }: { g: Guidance }) {
  return (
    <div className="space-y-1 rounded-lg bg-surface-hover px-3 py-2 text-xs text-foreground-secondary">
      <p>{g.guidance}</p>
      <p>
        <span className="font-medium text-foreground">When to use it. </span>
        {g.when}
      </p>
      <p>
        <span className="font-medium text-foreground">Example. </span>
        {g.example}
      </p>
    </div>
  );
}

function Step({ n, title, hint, children }: { n: number; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold text-foreground">
        {n}. {title}
      </h3>
      {hint && <p className="text-xs text-foreground-muted">{hint}</p>}
      {children}
    </section>
  );
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function Editor({ rule, rules, onDone }: { rule: PricingRule | null; rules: PricingRule[]; onDone: () => void }) {
  const creating = rule === null;
  const catalog = useFieldCatalog();
  const initial = rule?.ruleJson ? parseDocument(rule.ruleJson) : emptyForm("flat");
  const [rawMode, setRawMode] = useState(initial === null);
  const [rawText, setRawText] = useState(rule?.ruleJson ? JSON.stringify(rule.ruleJson, null, 2) : "");
  const [form, setForm] = useState<PricingForm>(initial ?? emptyForm("flat"));
  const [name, setName] = useState(rule?.name ?? "");
  const [description, setDescription] = useState(rule?.description ?? "");
  const [priority, setPriority] = useState(String(rule?.priority ?? 100));
  const [active, setActive] = useState(rule?.active ?? true);
  const [template, setTemplate] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const problems = useMemo(() => {
    if (rawMode) {
      const res = validatePricingRule(rawText);
      return res.valid ? [] : res.errors;
    }
    const built = buildDocument(form);
    return built.errors.length ? built.errors : validatePricingRule(built.doc).errors;
  }, [rawMode, rawText, form]);

  const draftDoc = useMemo((): PricingDocument | null => {
    if (rawMode) {
      const parsed = parseJson(rawText);
      return parsed.ok && parsed.value && typeof parsed.value === "object" ? (parsed.value as PricingDocument) : null;
    }
    const doc = buildDocument(form).doc;
    const when = form.when.trim() === "" ? { ok: true as const, value: null } : parseJson(form.when);
    return { ...doc, when: when.ok ? (when.value as PricingDocument["when"]) : null };
  }, [rawMode, rawText, form]);
  const whenUnparsed = !rawMode && form.when.trim() !== "" && !parseJson(form.when).ok;
  const formFromRaw = rawMode ? (() => {
    const parsed = parseJson(rawText);
    return parsed.ok ? parseDocument(parsed.value) : null;
  })() : null;

  const patch = (p: Partial<PricingForm>) => setForm((f) => ({ ...f, ...p }));
  const setAction = (key: ActionKey) => setForm((f) => ({ ...emptyForm(key), appliesKey: f.appliesKey, appliesValue: f.appliesValue, when: f.when, money: f.money, percent: f.percent }));

  function buildRules() {
    if (problems.length > 0 || !draftDoc) return { error: `Fix the problems listed under the rule before testing it: ${problems.join(" ")}` };
    const saved = rules
      .filter((r) => r.active && r.ruleJson && r.id !== rule?.id)
      .map((r) => ({ ...r.ruleJson, id: r.id, name: r.name, priority: r.priority }));
    const draft = { ...draftDoc, id: DRAFT_RULE_ID, name: name.trim() || "This rule", priority: Number(priority) || 0 };
    const order = (list: Array<{ priority: number }>) => [...list].sort((a, b) => a.priority - b.priority);
    return { withDraft: order([...saved, draft]), withoutDraft: order(saved) };
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const body = { name, description: description.trim() === "" ? null : description, priority: Number(priority), active, ruleJson: rawMode ? rawText : buildDocument(form).doc };
      if (creating) await quotingFetch("pricing/rules", { method: "POST", body });
      else await quotingFetch(`pricing/rules/${rule.id}`, { method: "PUT", body });
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  let n = 0;
  return (
    <Panel title={creating ? "New pricing rule" : `Edit ${rule.name}`} description="Rules run in priority order, lowest number first, and each later rule starts from the price the earlier rules produced.">
      {error && <ErrorBox testId="rule-save-error">{error}</ErrorBox>}

      {creating && !rawMode && (
        <Step n={++n} title="Start from a template, or from a blank rule" hint="A template fills in the structure. Prices are left blank so nothing is saved with an amount you did not choose.">
          <div className="grid gap-2 sm:grid-cols-2">
            {PRICING_TEMPLATES.map((t) => (
              <button
                key={t.id}
                type="button"
                data-testid={`rule-template-${t.id}`}
                aria-pressed={template === t.id}
                onClick={() => {
                  setTemplate(t.id);
                  setForm(t.form());
                  setName(t.name);
                  setDescription(t.description);
                  setPriority(String(t.priority));
                }}
                className={`rounded-lg border px-3 py-2 text-left text-xs ${template === t.id ? "border-accent bg-accent-light" : "border-border hover:bg-surface-hover"}`}
              >
                <span className="block text-sm font-medium text-foreground">{t.name}</span>
                <span className="block text-foreground-secondary">{t.summary}</span>
                <span className="mt-1 block text-foreground-muted">{t.fillIn}</span>
              </button>
            ))}
          </div>
        </Step>
      )}

      <Step n={++n} title="Name the rule and set its order">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name">
            <Input data-testid="rule-name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Priority" hint="Whole number. Lower runs first. Put price rules before the discounts and minimums that adjust them.">
            <Input type="number" data-testid="rule-priority" value={priority} onChange={(e) => setPriority(e.target.value)} />
          </Field>
        </div>
        <Field label="Description">
          <Input data-testid="rule-description" value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Check2 checked={active} onChange={setActive} label="Active" testId="rule-active" />
      </Step>

      {rawMode ? (
        <Field label="Rule document (JSON)" hint="This rule has a shape the guided form cannot show without changing it, so it is edited as JSON. The same validation applies on save.">
          <TextArea rows={14} data-testid="rule-raw-json" className="font-mono text-xs" value={rawText} onChange={(e) => setRawText(e.target.value)} />
          {formFromRaw && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setForm(formFromRaw);
                setRawMode(false);
              }}
            >
              Open this rule in the guided form
            </Button>
          )}
        </Field>
      ) : (
        <>
          <Step n={++n} title="Choose which line items the rule prices">
            <Select aria-label="Applies to" data-testid="rule-applies" value={form.appliesKey} onChange={(e) => patch({ appliesKey: e.target.value as AppliesKey, appliesValue: "" })}>
              {APPLIES_KEYS.map((k) => (
                <option key={k} value={k}>
                  {APPLIES_GUIDANCE[k].label}
                </option>
              ))}
            </Select>
            <div data-testid="applies-guidance">
              <Help g={APPLIES_GUIDANCE[form.appliesKey]} />
            </div>
            {form.appliesKey !== "all" && <Input aria-label="Match value" data-testid="rule-match-value" className="font-mono" placeholder={APPLIES_GUIDANCE[form.appliesKey].placeholder} value={form.appliesValue} onChange={(e) => patch({ appliesValue: e.target.value })} />}
          </Step>

          <Step n={++n} title="Choose how it prices them">
            <Select aria-label="Pricing action" data-testid="rule-action" value={form.actionKey} onChange={(e) => setAction(e.target.value as ActionKey)}>
              {ACTION_KEYS.map((k) => (
                <option key={k} value={k}>
                  {ACTION_GUIDANCE[k].label}
                </option>
              ))}
            </Select>
            <div data-testid="action-guidance">
              <Help g={ACTION_GUIDANCE[form.actionKey]} />
            </div>
            <RuleAmountFields form={form} patch={patch} />
          </Step>

          <Step n={++n} title="Limit the rule to certain deals (optional)" hint="Without a condition the rule applies to every deal. Only properties Quoting reads from the deal are listed, because a condition on any other property would never match.">
            <ConditionBuilder value={form.when} onChange={(when) => patch({ when })} catalog={catalog} noneText="No condition is set, so the rule applies to every deal." />
          </Step>
        </>
      )}

      <div className="rounded-lg border border-accent/40 bg-accent-light px-3 py-2" aria-live="polite">
        <p className="text-xs font-medium text-foreground-secondary">What this rule does</p>
        <p className="text-sm text-foreground" data-testid="rule-sentence">
          {draftDoc ? describePricingRule(draftDoc, catalog.catalog) : "The JSON does not parse yet, so the rule cannot be described."}
          {whenUnparsed && " The condition's JSON does not parse yet, so it is left out of this sentence."}
          {!active && " The rule is inactive, so it does not run until you turn it on."}
        </p>
      </div>

      {problems.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-xs text-danger" aria-label="Problems with this rule" data-testid="rule-problems">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}

      <Step n={rawMode ? 2 : ++n} title="Test it against a real deal" hint="Prices a synced deal with your other active rules plus this draft, using the same engine as a real quote. Nothing is saved or written to HubSpot.">
        <PricingRuleTest buildRules={buildRules} />
      </Step>

      <div className="flex gap-2">
        <Button onClick={save} data-testid="rule-save" disabled={saving || !name.trim() || problems.length > 0}>
          {saving ? "Saving..." : creating ? "Create rule" : "Save rule"}
        </Button>
        <Button variant="outline" data-testid="rule-cancel" onClick={onDone} disabled={saving}>
          Cancel
        </Button>
      </div>
    </Panel>
  );
}

export function PricingPage({ onChanged }: { onChanged?: () => void }) {
  const { data, error, reload } = useLoad(() => quotingFetch<{ rules: PricingRule[] }>("pricing/rules"));
  const [editing, setEditing] = useState<PricingRule | "new" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [guide, setGuide] = useState(false);
  const guideModal = guide && (
    <PricingGuide
      onClose={(changed) => {
        setGuide(false);
        if (changed) {
          setSaved(true);
          reload();
          onChanged?.();
        }
      }}
    />
  );

  async function remove(r: PricingRule) {
    if (!window.confirm(`Delete the pricing rule ${r.name}?`)) return;
    setActionError(null);
    try {
      await quotingFetch(`pricing/rules/${r.id}`, { method: "DELETE" });
      setSaved(true);
      reload();
      onChanged?.();
    } catch (e) {
      setActionError(errorText(e));
    }
  }

  if (editing)
    return (
      <Editor
        key={editing === "new" ? "new" : editing.id}
        rule={editing === "new" ? null : editing}
        rules={data?.rules ?? []}
        onDone={() => {
          setEditing(null);
          setSaved(true);
          reload();
          onChanged?.();
        }}
      />
    );
  return (
    <Panel
      title="Pricing rules"
      description="Rules that price the line items on a deal before a quote is built."
      actions={
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setGuide(true)} data-testid="open-pricing-guide">
            Set up pricing with a guide
          </Button>
          <Button size="sm" data-testid="add-pricing-rule" onClick={() => setEditing("new")}>
            <Plus className="mr-1 h-4 w-4" />
            Add a pricing rule
          </Button>
        </div>
      }
    >
      {guideModal}
      <PageGuide content={PAGE_GUIDES.pricing} inGuide={onChanged !== undefined} />
      {saved && !error && !actionError && <SavedNote testId="rules-saved">Pricing rule changes saved.</SavedNote>}
      {(error || actionError) && <ErrorBox testId="rules-error">{error ?? actionError}</ErrorBox>}
      {!data && !error && <Loading what="pricing rules" />}
      {data && data.rules.length === 0 && (
        <p className="rounded-md border border-dashed border-border px-3 py-2 text-sm text-foreground-secondary" data-testid="rules-empty-guide">
          {"No pricing rules exist yet. "}
          <button type="button" className="font-medium text-accent underline" onClick={() => setGuide(true)}>
            Set up pricing with a guide
          </button>
          {" to write the first rule step by step, or use Add a pricing rule."}
        </p>
      )}
      {data && data.rules.length > 0 && (
        <div className="divide-y divide-border rounded-lg border border-border">
          {[...data.rules].sort((a, b) => a.priority - b.priority).map((r) => (
            <div key={r.id} data-testid="rule-row" className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{r.name}</p>
                <p className="truncate text-xs text-foreground-muted">Priority {r.priority}{r.description ? ` | ${r.description}` : ""}</p>
              </div>
              <div className="flex items-center gap-2">
                {r.isBuiltin && <Badge variant="secondary">Built-in</Badge>}
                <Badge data-testid="rule-state" variant={r.active ? "success" : "secondary"}>{r.active ? "Active" : "Inactive"}</Badge>
                <Button size="sm" variant="outline" data-testid="rule-edit" onClick={() => setEditing(r)}>
                  Edit
                </Button>
                {!r.isBuiltin && (
                  <Button size="sm" variant="ghost" data-testid="rule-delete" onClick={() => remove(r)}>
                    Delete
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
