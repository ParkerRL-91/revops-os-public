"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorText, quotingFetch, useLoad } from "./api";
import { ConditionBuilder, useFieldCatalog } from "./condition-builder";
import { conditionFromText, conditionToJson } from "./condition-model";
import { GuideLink, PAGE_GUIDES, PageGuide } from "./page-guide";
import { describeSectionRule } from "./rule-sentence";
import { SectionRuleTest } from "./rule-test-panel";
import { slugifySectionId } from "./setup-status";
import { Check2, ErrorBox, Field, Loading, Panel, SavedNote, TextArea } from "./ui";

export interface SectionSummary {
  id: string;
  sectionId: string;
  name: string;
  sortOrder: number;
  defaultOn: boolean;
  active: boolean;
  isBuiltin: boolean;
  hasRule: boolean;
}
interface SectionDetail extends SectionSummary {
  body: string;
  ruleJson: Record<string, unknown> | null;
  notes: string | null;
}

export const RULE_EXAMPLES: { label: string; rule: unknown }[] = [
  { label: "Deal currency is EUR", rule: { op: "EQ", source: "deal", property: "deal_currency_code", value: "EUR" } },
  {
    label: "Any line item SKU starts with Seat-",
    rule: { op: "SKU_PREFIX", prefix: "Seat-" },
  },
  {
    label: "Both conditions must hold",
    rule: {
      op: "ALL",
      children: [
        { op: "EQ", source: "deal", property: "dealtype", value: "newbusiness" },
        { op: "GTE", source: "deal", property: "amount", value: 50000 },
      ],
    },
  },
];

export function toggleSection(id: string, patch: { active?: boolean; defaultOn?: boolean }): Promise<unknown> {
  return quotingFetch<SectionDetail>(`sections/${id}`).then((d) =>
    quotingFetch(`sections/${id}`, {
      method: "PUT",
      body: { name: d.name, body: d.body, ruleJson: d.ruleJson, sortOrder: d.sortOrder, defaultOn: d.defaultOn, active: d.active, notes: d.notes, ...patch },
    })
  );
}

function Editor({ section, onDone }: { section: SectionDetail | null; onDone: () => void }) {
  const creating = section === null;
  const catalog = useFieldCatalog();
  const [sectionId, setSectionId] = useState(section?.sectionId ?? "");
  const [name, setName] = useState(section?.name ?? "");
  const [sortOrder, setSortOrder] = useState(String(section?.sortOrder ?? 100));
  const [body, setBody] = useState(section?.body ?? "");
  const [rule, setRule] = useState(section?.ruleJson ? JSON.stringify(section.ruleJson, null, 2) : "");
  const [notes, setNotes] = useState(section?.notes ?? "");
  const [defaultOn, setDefaultOn] = useState(section?.defaultOn ?? false);
  const [active, setActive] = useState(section?.active ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsedRule = conditionFromText(rule);
  const ruleNode = parsedRule.ok ? conditionToJson(parsedRule.state) : null;
  let ruleForTest: Parameters<typeof SectionRuleTest>[0]["rule"] = { node: ruleNode };
  if (!parsedRule.ok) {
    try {
      ruleForTest = { node: JSON.parse(rule) };
    } catch {
      ruleForTest = { error: "The rule's JSON does not parse yet, so it cannot be tested." };
    }
  }
  const sentence = !parsedRule.ok
    ? "This section's rule is held in JSON, so it is not described here. Test it against a deal to see whether it matches."
    : describeSectionRule(ruleNode, defaultOn, catalog.catalog);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const payload = { name, body, ruleJson: rule.trim() === "" ? null : rule, sortOrder: Number(sortOrder), defaultOn, active, notes: notes.trim() === "" ? null : notes };
      if (creating) await quotingFetch("sections", { method: "POST", body: { ...payload, sectionId: sectionId || slugifySectionId(name) } });
      else await quotingFetch(`sections/${section.id}`, { method: "PUT", body: payload });
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Panel title={creating ? "New section" : `Edit ${section.name}`} description="Section bodies are HTML. Insert variables with double braces, for example {{company.name}} or {{term_start}}.">
      {error && <ErrorBox>{error}</ErrorBox>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Section id" hint={creating ? "Lowercase letters, digits and hyphens. It cannot change later." : "The id is fixed after creation."}>
          <Input value={creating ? sectionId || slugifySectionId(name) : sectionId} disabled={!creating} onChange={(e) => setSectionId(e.target.value)} />
        </Field>
        <Field label="Sort order" hint="Lower numbers appear first in the library.">
          <Input type="number" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} />
        </Field>
      </div>
      <Field label="Body (HTML)">
        <TextArea rows={10} className="font-mono text-xs" value={body} onChange={(e) => setBody(e.target.value)} />
      </Field>
      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">Inclusion rule (optional)</h3>
        <p className="text-xs text-foreground-muted">
          When a rule is set, the section is added automatically to quotes whose deal matches it. Leave it empty to include the section only when a rep or the template adds it. Rules read the deal, company and line-item data Quoting loads; only those properties are listed.
        </p>
        <ConditionBuilder value={rule} onChange={setRule} catalog={catalog} noneText="No rule is set, so the section is never added automatically." />
        <div className="flex flex-wrap gap-2">
          {RULE_EXAMPLES.map((ex) => (
            <Button key={ex.label} type="button" size="sm" variant="outline" onClick={() => setRule(JSON.stringify(ex.rule, null, 2))}>
              Start from the example: {ex.label}
            </Button>
          ))}
        </div>
        <div className="rounded-lg border border-accent/40 bg-accent-light px-3 py-2" aria-live="polite">
          <p className="text-xs font-medium text-foreground-secondary">What this rule does</p>
          <p className="text-sm text-foreground" data-testid="rule-sentence">
            {sentence}
          </p>
        </div>
        <details className="rounded-lg border border-border px-3 py-2">
          <summary className="cursor-pointer text-sm font-medium text-foreground">Test this rule against a real deal</summary>
          <div className="mt-2">
            <SectionRuleTest rule={ruleForTest} defaultOn={defaultOn} />
          </div>
        </details>
      </section>
      <Field label="Notes (internal)">
        <TextArea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <div className="flex flex-wrap gap-6">
        <Check2 checked={defaultOn} onChange={setDefaultOn} label="On by default in new quotes" />
        <Check2 checked={active} onChange={setActive} label="Active" />
      </div>
      <div className="flex gap-2">
        <Button onClick={save} disabled={saving || !name.trim()}>
          {saving ? "Saving..." : creating ? "Create section" : "Save section"}
        </Button>
        <Button variant="outline" onClick={onDone} disabled={saving}>
          Cancel
        </Button>
      </div>
    </Panel>
  );
}

export function SectionsPage({ onChanged }: { onChanged?: () => void }) {
  const { data, error, reload } = useLoad(() => quotingFetch<{ sections: SectionSummary[] }>("sections"));
  const [editing, setEditing] = useState<SectionDetail | "new" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function open(id: string) {
    setActionError(null);
    try {
      setEditing(await quotingFetch<SectionDetail>(`sections/${id}`));
    } catch (e) {
      setActionError(errorText(e));
    }
  }
  async function deactivate(s: SectionSummary) {
    setActionError(null);
    try {
      await quotingFetch(`sections/${s.id}`, { method: "DELETE" });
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
        section={editing === "new" ? null : editing}
        onDone={() => {
          if (editing) setSaved(true);
          setEditing(null);
          reload();
          onChanged?.();
        }}
      />
    );
  return (
    <Panel
      title="Sections"
      description="Reusable terms blocks that templates compose into quotes."
      actions={
        <Button size="sm" onClick={() => setEditing("new")}>
          <Plus className="mr-1 h-4 w-4" />
          Add a section
        </Button>
      }
    >
      <PageGuide content={PAGE_GUIDES.sections} inGuide={onChanged !== undefined} />
      {saved && <SavedNote>Section saved.</SavedNote>}
      {(error || actionError) && <ErrorBox>{error ?? actionError}</ErrorBox>}
      {!data && !error && <Loading what="sections" />}
      {data && data.sections.length === 0 && <GuideLink>No sections exist yet. Add the first section with the button above.</GuideLink>}
      {data && data.sections.length > 0 && (
        <div className="divide-y divide-border rounded-lg border border-border">
          {data.sections.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{s.name}</p>
                <p className="text-xs text-foreground-muted">
                  {s.sectionId} | order {s.sortOrder}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {s.isBuiltin && <Badge variant="secondary">Built-in</Badge>}
                {s.hasRule && <Badge variant="outline">Rule</Badge>}
                {s.defaultOn && <Badge variant="outline">On by default</Badge>}
                <Badge variant={s.active ? "success" : "secondary"}>{s.active ? "Active" : "Inactive"}</Badge>
                <Button size="sm" variant="outline" onClick={() => open(s.id)}>
                  Edit
                </Button>
                {s.active && (
                  <Button size="sm" variant="ghost" onClick={() => deactivate(s)}>
                    Deactivate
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
