"use client";

import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fetchJson } from "@/lib/fetch-json";
import { FilterValueInput } from "@/components/recipe-builder/filter-value-input";
import type { ValueControl } from "@/components/recipe-builder/wizard-logic";
import {
  addAt,
  blankRow,
  buildFieldCatalog,
  conditionFromText,
  conditionToText,
  encodeValue,
  fieldForRow,
  itemAt,
  newGroup,
  newRow,
  operatorChoicesFor,
  operatorForRow,
  removeAt,
  replaceAt,
  rowValue,
  withOperator,
  withValue,
  type CondGroup,
  type CondItem,
  type CondRow,
  type FieldDef,
  type Path,
  type SchemaProperty,
} from "./condition-model";
import { Select, TextArea } from "./ui";

interface Catalog {
  catalog: FieldDef[];
  error: string | null;
  loading: boolean;
}

let schemaRequest: Promise<{ deals?: SchemaProperty[]; companies?: SchemaProperty[] }> | null = null;

function loadSchema() {
  schemaRequest ??= fetchJson<{ properties?: { deals?: SchemaProperty[]; companies?: SchemaProperty[] } }>("/api/schema")
    .then((body) => {
      if (!body.properties) throw new Error("The property list response had no properties.");
      return body.properties;
    })
    .catch((err) => {
      schemaRequest = null;
      throw err;
    });
  return schemaRequest;
}

/** Deal and company fields Quoting loads, labeled from the org's HubSpot property list (the recipe wizard's /api/schema). */
export function useFieldCatalog(): Catalog {
  const [state, setState] = useState<Catalog>({ catalog: buildFieldCatalog(null), error: null, loading: true });
  useEffect(() => {
    let cancelled = false;
    loadSchema()
      .then((props) => !cancelled && setState({ catalog: buildFieldCatalog(props), error: null, loading: false }))
      .catch((e) => !cancelled && setState({ catalog: buildFieldCatalog(null), error: e instanceof Error ? e.message : String(e), loading: false }));
    return () => {
      cancelled = true;
    };
  }, []);
  return state;
}

const SOURCE_LABEL = { deal: "Deal", company: "Company", lineItems: "Line items" } as const;

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function RowEditor({ row, catalog, onChange, onRemove }: { row: CondRow; catalog: FieldDef[]; onChange: (row: CondRow) => void; onRemove: () => void }) {
  const field = fieldForRow(row, catalog);
  const [draft, setDraft] = useState<string | null>(null);
  const choices = field ? operatorChoicesFor(row, field.kind) : [];
  const current = field ? operatorForRow(row, field.kind) : null;
  const stored = rowValue(row);
  // Typed text is kept as typed while it still encodes to the stored value, so "1." or "A, " survive a keystroke.
  const shown = current && draft !== null && sameValue(encodeValue(current.input, draft), encodeValue(current.input, stored)) ? draft : stored;
  const fields = field && !catalog.some((f) => f.key === field.key) ? [...catalog, field] : catalog;

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-start gap-2">
        <Select
          aria-label="Field"
          data-testid="condition-field"
          className="h-9 w-56 text-xs"
          value={field?.key ?? ""}
          onChange={(e) => {
            const next = fields.find((f) => f.key === e.target.value);
            if (next) {
              setDraft(null);
              onChange(newRow(next));
            }
          }}
        >
          {!field && <option value="">Choose a field...</option>}
          {(["deal", "company", "lineItems"] as const).filter((source) => fields.some((f) => f.source === source)).map((source) => (
            <optgroup key={source} label={SOURCE_LABEL[source]}>
              {fields
                .filter((f) => f.source === source)
                .map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label}
                  </option>
                ))}
            </optgroup>
          ))}
        </Select>
        {field && current && (
          <Select aria-label="Operator" data-testid="condition-operator" className="h-9 w-52 text-xs" value={current.key} onChange={(e) => onChange(withOperator(row, field, e.target.value))}>
            {choices.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </Select>
        )}
        {field && current && current.input !== "none" && (
          <div className="min-w-[12rem] flex-1">
            <FilterValueInput
              control={current.input as ValueControl}
              value={shown}
              objectType={field.source === "company" ? "companies" : "deals"}
              property={field.property ?? ""}
              onChange={(v) => {
                if (typeof v === "string") setDraft(v);
                onChange(withValue(row, field, v));
              }}
            />
          </div>
        )}
        <Button size="icon" variant="ghost" aria-label="Remove this condition" data-testid="condition-remove" onClick={onRemove}>
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
      {field?.problem && (
        <p role="alert" className="text-xs text-danger">
          {field.problem}
        </p>
      )}
      {field?.kind === "date" && <p className="text-xs text-foreground-muted">Rules compare dates by day only; before and after comparisons are not available in the rule engine.</p>}
    </div>
  );
}

const JOIN_OPTIONS = [
  { key: "ALL", label: "All of these are true" },
  { key: "ANY", label: "Any of these is true" },
  { key: "not:ANY", label: "None of these is true" },
  { key: "not:ALL", label: "Not all of these are true" },
];

function GroupEditor({ group, path, root, catalog, onRoot }: { group: CondGroup; path: Path; root: CondItem; catalog: FieldDef[]; onRoot: (root: CondItem | null) => void }) {
  const joinKey = `${group.negated ? "not:" : ""}${group.join}`;
  return (
    <div className={`space-y-3 rounded-lg border border-border p-3 ${path.length % 2 === 1 ? "bg-surface-hover" : ""}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label="How the conditions combine"
          data-testid="condition-join"
          className="h-9 w-60 text-xs"
          value={joinKey}
          onChange={(e) => {
            const v = e.target.value;
            onRoot(replaceAt(root, path, { ...group, negated: v.startsWith("not:"), join: v.endsWith("ANY") ? "ANY" : "ALL" }));
          }}
        >
          {JOIN_OPTIONS.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </Select>
        <Button size="sm" variant="ghost" onClick={() => onRoot(removeAt(root, path))}>
          <Trash2 className="mr-1 h-4 w-4" />
          Remove this group
        </Button>
      </div>
      {group.items.map((item, i) => (
        <ItemEditor key={i} item={item} path={[...path, i]} root={root} catalog={catalog} onRoot={onRoot} />
      ))}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" data-testid="condition-add" onClick={() => onRoot(addAt(root, path, blankRow()))}>
          <Plus className="mr-1 h-4 w-4" />
          Add a condition
        </Button>
        <Button size="sm" variant="outline" data-testid="condition-add-group" onClick={() => onRoot(addAt(root, path, newGroup(group.join === "ALL" ? "ANY" : "ALL")))}>
          <Plus className="mr-1 h-4 w-4" />
          Add a group
        </Button>
      </div>
    </div>
  );
}

function ItemEditor({ item, path, root, catalog, onRoot }: { item: CondItem; path: Path; root: CondItem; catalog: FieldDef[]; onRoot: (root: CondItem | null) => void }) {
  if (item.kind === "group") return <GroupEditor group={item} path={path} root={root} catalog={catalog} onRoot={onRoot} />;
  return <RowEditor row={item} catalog={catalog} onChange={(row) => onRoot(replaceAt(root, path, row))} onRemove={() => onRoot(removeAt(root, path))} />;
}

/**
 * Visual editor for a rule condition. The value is the condition's JSON text ("" for none) in the
 * existing grammar; every edit writes that text, and Advanced shows it for direct editing.
 */
export function ConditionBuilder({ value, onChange, catalog, noneText }: { value: string; onChange: (text: string) => void; catalog: Catalog; noneText: string }) {
  const parsed = conditionFromText(value);
  const [advanced, setAdvanced] = useState(!parsed.ok);
  const envelope = parsed.ok && parsed.envelope;
  const setRoot = (root: CondItem | null) => onChange(conditionToText(root, envelope));
  const root = parsed.ok ? parsed.state : null;

  return (
    <div className="space-y-3">
      {catalog.error && (
        <p role="alert" className="text-xs text-danger">
          HubSpot property names could not be loaded ({catalog.error}), so fields are listed by their internal names and treated as text.
        </p>
      )}
      {advanced ? (
        <div className="space-y-1">
          <TextArea aria-label="Condition JSON" data-testid="condition-json" rows={8} className="font-mono text-xs" value={value} onChange={(e) => onChange(e.target.value)} placeholder='{"op":"EQ","source":"deal","property":"deal_currency_code","value":"GBP"}' />
          {!parsed.ok && <p className="text-xs text-foreground-muted">{parsed.reason} It stays in JSON until the builder can show it; the rest of the rule is unaffected.</p>}
        </div>
      ) : root === null ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-border px-3 py-3">
          <p className="text-sm text-foreground-secondary">{noneText}</p>
          <Button size="sm" variant="outline" data-testid="condition-add" onClick={() => setRoot(blankRow())}>
            <Plus className="mr-1 h-4 w-4" />
            Add a condition
          </Button>
        </div>
      ) : root.kind === "row" ? (
        <div className="space-y-3 rounded-lg border border-border p-3">
          <RowEditor row={root} catalog={catalog.catalog} onChange={setRoot} onRemove={() => setRoot(null)} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" data-testid="condition-add" onClick={() => setRoot(addAt(root, [], blankRow()))}>
              <Plus className="mr-1 h-4 w-4" />
              Add another condition
            </Button>
            <Button size="sm" variant="outline" data-testid="condition-add-group" onClick={() => setRoot(addAt(root, [], newGroup("ANY")))}>
              <Plus className="mr-1 h-4 w-4" />
              Add a group
            </Button>
          </div>
        </div>
      ) : (
        <GroupEditor group={itemAt(root, []) as CondGroup} path={[]} root={root} catalog={catalog.catalog} onRoot={setRoot} />
      )}
      <Button
        size="sm"
        variant="ghost"
        data-testid="condition-advanced-toggle"
        disabled={advanced && !parsed.ok}
        title={advanced && !parsed.ok ? parsed.reason : undefined}
        onClick={() => setAdvanced(!advanced)}
      >
        {advanced ? "Back to the visual builder" : "Advanced: edit the condition as JSON"}
      </Button>
    </div>
  );
}
