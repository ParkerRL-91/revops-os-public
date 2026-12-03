"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  COLUMN_DEFAULT_LABELS,
  COLUMN_KEYS,
  HEADER_DEFAULT_LABELS,
  HEADER_KEYS,
  TOTALS_DISPLAYS,
  TOTALS_DISPLAY_LABELS,
  defaultColumnConfig,
  defaultHeaderConfig,
  normalizeColumnConfig,
  normalizeHeaderConfig,
  type ColumnConfig,
  type HeaderConfig,
  type TotalsDisplay,
} from "@/lib/quoting/templates";
import { STYLE_ACCENTS, STYLE_PRESETS } from "@/lib/quoting/style";
import { LOOK_META } from "@/lib/quoting/quote-looks";
import { errorText, quotingFetch, useLoad } from "./api";
import { GuideLink, PAGE_GUIDES, PageGuide } from "./page-guide";
import type { SectionSummary } from "./sections-page";
import { Check2, ErrorBox, Field, Loading, Panel, SavedNote, Select } from "./ui";

export interface TemplateSummary {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  isDefault: boolean;
  isBuiltin: boolean;
  version: number;
  sectionCount: number;
  mandatoryCount: number;
}
interface TemplateSectionRow {
  sectionId: string;
  name?: string;
  sectionActive?: boolean;
  mandatory: boolean;
  defaultOn: boolean | null;
}
interface TemplateDetail extends TemplateSummary {
  columnConfig: ColumnConfig;
  headerConfig: HeaderConfig;
  styleConfig: Record<string, unknown> | null;
  sections: TemplateSectionRow[];
}

function Editor({ template, sections, onDone }: { template: TemplateDetail | null; sections: SectionSummary[]; onDone: () => void }) {
  const creating = template === null;
  const [name, setName] = useState(template?.name ?? "");
  const [description, setDescription] = useState(template?.description ?? "");
  const [active, setActive] = useState(template?.active ?? true);
  const [makeDefault, setMakeDefault] = useState(false);
  const [columns, setColumns] = useState<ColumnConfig>(() => {
    // A template saved before Term and Term total shows them as the renderer does (read-time defaults).
    const base = template ? normalizeColumnConfig(template.columnConfig) : defaultColumnConfig();
    const known = new Set(base.columns.map((c) => c.key));
    return { ...base, columns: [...base.columns, ...COLUMN_KEYS.filter((k) => !known.has(k)).map((key) => ({ key, enabled: false }))] };
  });
  const [header, setHeader] = useState<HeaderConfig>(() => {
    const base = template ? normalizeHeaderConfig(template.headerConfig) : defaultHeaderConfig();
    const known = new Set(base.map((h) => h.key));
    return [...base, ...HEADER_KEYS.filter((k) => !known.has(k)).map((key) => ({ key, enabled: false }))];
  });
  const [style, setStyle] = useState<Record<string, unknown>>(template?.styleConfig ?? { preset: "ledger", accent: STYLE_ACCENTS[0], showLogo: true });
  const [rows, setRows] = useState<TemplateSectionRow[]>(template?.sections ?? []);
  const [adding, setAdding] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const available = sections.filter((s) => s.active && !rows.some((r) => r.sectionId === s.sectionId));
  const move = (i: number, d: number) =>
    setRows((r) => {
      const next = [...r];
      [next[i], next[i + d]] = [next[i + d], next[i]];
      return next;
    });
  const patchRow = (i: number, p: Partial<TemplateSectionRow>) => setRows((r) => r.map((row, j) => (j === i ? { ...row, ...p } : row)));

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const body = {
        name,
        description: description.trim() === "" ? null : description,
        active,
        columnConfig: columns,
        headerConfig: header,
        styleConfig: style,
        sections: rows.map((r) => ({ sectionId: r.sectionId, mandatory: r.mandatory, defaultOn: r.defaultOn })),
      };
      if (creating) await quotingFetch("templates", { method: "POST", body: { ...body, isDefault: makeDefault } });
      else await quotingFetch(`templates/${template.id}`, { method: "PUT", body });
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Panel title={creating ? "New template" : `Edit ${template.name}`} description="A template fixes the sections, products table, header fields and look a quote starts from. Changing sections, columns, header or style bumps the version, which tells reps mid-build that the template changed.">
      {error && <ErrorBox>{error}</ErrorBox>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Description">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
      </div>
      <div className="flex flex-wrap gap-6">
        <Check2 checked={active} onChange={setActive} label="Active" />
        {creating && <Check2 checked={makeDefault} onChange={setMakeDefault} label="Use as the default template" disabled={!active} />}
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">Sections</h3>
        <p className="text-xs text-foreground-muted">Order is the order on the quote. Mandatory sections cannot be removed by a rep. Default on or off overrides the library setting for this template.</p>
        {rows.length === 0 && <p className="text-sm text-foreground-secondary">No sections yet. A template needs at least one.</p>}
        {rows.map((row, i) => (
          <div key={row.sectionId} className="flex flex-wrap items-center gap-3 rounded-lg border border-border px-3 py-2">
            <span className="min-w-0 flex-1 truncate text-sm text-foreground">{row.name ?? sections.find((s) => s.sectionId === row.sectionId)?.name ?? row.sectionId}</span>
            {row.sectionActive === false && <Badge variant="warning">Inactive section</Badge>}
            <Check2 checked={row.mandatory} onChange={(v) => patchRow(i, { mandatory: v })} label="Mandatory" />
            <Select
              aria-label={`Default for ${row.sectionId}`}
              className="w-40"
              value={row.defaultOn === null ? "inherit" : row.defaultOn ? "on" : "off"}
              onChange={(e) => patchRow(i, { defaultOn: e.target.value === "inherit" ? null : e.target.value === "on" })}
            >
              <option value="inherit">Library default</option>
              <option value="on">Default on</option>
              <option value="off">Default off</option>
            </Select>
            <Button size="icon" variant="ghost" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
              <ArrowUp className="h-4 w-4" />
            </Button>
            <Button size="icon" variant="ghost" aria-label="Move down" disabled={i === rows.length - 1} onClick={() => move(i, 1)}>
              <ArrowDown className="h-4 w-4" />
            </Button>
            <Button size="icon" variant="ghost" aria-label={`Remove ${row.sectionId}`} onClick={() => setRows((r) => r.filter((_, j) => j !== i))}>
              <X className="h-4 w-4" />
            </Button>
          </div>
        ))}
        <div className="flex gap-2">
          <Select aria-label="Section to add" value={adding} onChange={(e) => setAdding(e.target.value)} className="max-w-xs">
            <option value="">Choose a section to add</option>
            {available.map((s) => (
              <option key={s.sectionId} value={s.sectionId}>
                {s.name}
              </option>
            ))}
          </Select>
          <Button
            variant="outline"
            disabled={!adding}
            onClick={() => {
              const s = sections.find((x) => x.sectionId === adding)!;
              setRows((r) => [...r, { sectionId: s.sectionId, name: s.name, sectionActive: true, mandatory: false, defaultOn: null }]);
              setAdding("");
            }}
          >
            <Plus className="mr-1 h-4 w-4" />
            Add section
          </Button>
        </div>
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">Products table columns</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          {columns.columns.map((col, i) => (
            <div key={col.key} className="flex items-center gap-2">
              <Check2 checked={col.enabled} onChange={(v) => setColumns((c) => ({ ...c, columns: c.columns.map((x, j) => (j === i ? { ...x, enabled: v } : x)) }))} label={COLUMN_DEFAULT_LABELS[col.key as keyof typeof COLUMN_DEFAULT_LABELS] ?? col.key} />
              <Input
                aria-label={`Label for ${col.key}`}
                className="h-8"
                placeholder="Custom label"
                value={col.label ?? ""}
                onChange={(e) => setColumns((c) => ({ ...c, columns: c.columns.map((x, j) => (j === i ? { ...x, label: e.target.value || undefined } : x)) }))}
              />
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <Check2 checked={columns.showTotalRow} onChange={(v) => setColumns((c) => ({ ...c, showTotalRow: v }))} label="Show a total row" />
          <Input aria-label="Total row label" className="h-8 max-w-xs" placeholder="Total" value={columns.totalLabel ?? ""} onChange={(e) => setColumns((c) => ({ ...c, totalLabel: e.target.value || undefined }))} />
        </div>
        <Field
          label="Totals display"
          hint="Contract totals show recurring per year, one-time fees, annual contract value (ACV) and total contract value (TCV). The year-by-year schedule shows each contract year's total (one-time fees in Year 1), then the TCV. A quote whose lines are all one billing period shows a single total either way."
        >
          <Select
            aria-label="Totals display"
            value={columns.totalsDisplay ?? "contract"}
            onChange={(e) => setColumns((c) => ({ ...c, totalsDisplay: e.target.value as TotalsDisplay }))}
            className="max-w-xs"
            data-testid="template-totals-display"
          >
            {TOTALS_DISPLAYS.map((d) => (
              <option key={d} value={d}>
                {TOTALS_DISPLAY_LABELS[d]}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">Header fields</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          {header.map((h, i) => (
            <div key={h.key} className="flex items-center gap-2">
              <Check2 checked={h.enabled} onChange={(v) => setHeader((all) => all.map((x, j) => (j === i ? { ...x, enabled: v } : x)))} label={HEADER_DEFAULT_LABELS[h.key as keyof typeof HEADER_DEFAULT_LABELS] ?? h.key} />
              <Input
                aria-label={`Label for ${h.key}`}
                className="h-8"
                placeholder="Custom label"
                value={h.label ?? ""}
                onChange={(e) => setHeader((all) => all.map((x, j) => (j === i ? { ...x, label: e.target.value || undefined } : x)))}
              />
            </div>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">Look</h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Document look" hint={LOOK_META[(style.preset as keyof typeof LOOK_META) ?? "ledger"]?.blurb}>
            <Select value={String(style.preset ?? "ledger")} onChange={(e) => setStyle((s) => ({ ...s, preset: e.target.value }))}>
              {STYLE_PRESETS.map((p) => (
                <option key={p} value={p}>
                  {LOOK_META[p].label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Accent color">
            <Select value={String(style.accent ?? STYLE_ACCENTS[0])} onChange={(e) => setStyle((s) => ({ ...s, accent: e.target.value }))}>
              {STYLE_ACCENTS.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Check2 checked={style.showLogo !== false} onChange={(v) => setStyle((s) => ({ ...s, showLogo: v }))} label="Show the logo on the quote" />
      </div>

      <div className="flex gap-2">
        <Button onClick={save} disabled={saving || !name.trim()}>
          {saving ? "Saving..." : creating ? "Create template" : "Save template"}
        </Button>
        <Button variant="outline" onClick={onDone} disabled={saving}>
          Cancel
        </Button>
      </div>
    </Panel>
  );
}

export function TemplatesPage({ onChanged }: { onChanged?: () => void }) {
  const list = useLoad(() => quotingFetch<{ templates: TemplateSummary[] }>("templates"));
  const sectionsLoad = useLoad(() => quotingFetch<{ sections: SectionSummary[] }>("sections"));
  const [editing, setEditing] = useState<TemplateDetail | "new" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function run(label: string, fn: () => Promise<unknown>) {
    setActionError(null);
    try {
      await fn();
      setSaved(true);
      list.reload();
      onChanged?.();
    } catch (e) {
      setActionError(`${label}: ${errorText(e)}`);
    }
  }

  if (editing && sectionsLoad.data)
    return (
      <Editor
        key={editing === "new" ? "new" : editing.id}
        template={editing === "new" ? null : editing}
        sections={sectionsLoad.data.sections}
        onDone={() => {
          setEditing(null);
          setSaved(true);
          list.reload();
          onChanged?.();
        }}
      />
    );

  const error = list.error ?? sectionsLoad.error ?? actionError;
  return (
    <Panel
      title="Templates"
      description="The starting point for every quote. The default template is preselected when a rep creates a quote."
      actions={
        <Button size="sm" disabled={!sectionsLoad.data} onClick={() => setEditing("new")}>
          <Plus className="mr-1 h-4 w-4" />
          Add a template
        </Button>
      }
    >
      <PageGuide content={PAGE_GUIDES.templates} inGuide={onChanged !== undefined} />
      {saved && !error && <SavedNote>Template changes saved.</SavedNote>}
      {error && <ErrorBox>{error}</ErrorBox>}
      {!list.data && !list.error && <Loading what="templates" />}
      {list.data && list.data.templates.length === 0 && (onChanged ? <p className="text-sm text-foreground-secondary">No templates exist yet. Add the first template with the button above.</p> : <GuideLink>No templates exist yet. Add the first template with the button above.</GuideLink>)}
      {list.data && list.data.templates.length > 0 && (
        <div className="divide-y divide-border rounded-lg border border-border">
          {list.data.templates.map((t) => (
            <div key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{t.name}</p>
                <p className="text-xs text-foreground-muted">
                  Version {t.version} | {t.sectionCount} sections, {t.mandatoryCount} mandatory
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {t.isDefault && <Badge>Default</Badge>}
                <Badge variant={t.active ? "success" : "secondary"}>{t.active ? "Active" : "Inactive"}</Badge>
                <Button size="sm" variant="outline" onClick={() => run("Open", async () => setEditing(await quotingFetch<TemplateDetail>(`templates/${t.id}`)))}>
                  Edit
                </Button>
                <Button size="sm" variant="outline" onClick={() => run("Duplicate", () => quotingFetch(`templates/${t.id}?action=duplicate`, { method: "POST" }))}>
                  Duplicate
                </Button>
                {t.active && !t.isDefault && (
                  <Button size="sm" variant="outline" onClick={() => run("Set default", () => quotingFetch(`templates/${t.id}?action=setDefault`, { method: "POST" }))}>
                    Make default
                  </Button>
                )}
                {t.active && (
                  <Button size="sm" variant="ghost" onClick={() => run("Deactivate", () => quotingFetch(`templates/${t.id}`, { method: "DELETE" }))}>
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

