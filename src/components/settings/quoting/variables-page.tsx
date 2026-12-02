"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RESERVED_VARIABLE_NAMES } from "@/lib/quoting/rules/tokens";
import { errorText, quotingFetch, useLoad } from "./api";
import { GuideLink, PAGE_GUIDES, PageGuide } from "./page-guide";
import { Check2, ErrorBox, Field, Loading, Panel, SavedNote } from "./ui";

interface Variable {
  id: string;
  name: string;
  value: string;
  description: string | null;
  active: boolean;
  isBuiltin: boolean;
}

function Editor({ variable, onDone }: { variable: Variable | null; onDone: () => void }) {
  const creating = variable === null;
  const [name, setName] = useState(variable?.name ?? "");
  const [value, setValue] = useState(variable?.value ?? "");
  const [description, setDescription] = useState(variable?.description ?? "");
  const [active, setActive] = useState(variable?.active ?? true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const body = { name, value, description: description.trim() === "" ? null : description, active };
      if (creating) await quotingFetch("variables", { method: "POST", body });
      else await quotingFetch(`variables/${variable.id}`, { method: "PUT", body });
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Panel title={creating ? "New variable" : `Edit ${variable.name}`} description={`Section bodies reference a variable as {{name}}. The name cannot change after creation. Computed names are reserved: ${RESERVED_VARIABLE_NAMES.join(", ")}.`}>
      {error && <ErrorBox>{error}</ErrorBox>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" hint="Letters, digits and underscores.">
          <Input value={name} disabled={!creating} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Value">
          <Input value={value} onChange={(e) => setValue(e.target.value)} />
        </Field>
      </div>
      <Field label="Description">
        <Input value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Check2 checked={active} onChange={setActive} label="Active" />
      <div className="flex gap-2">
        <Button onClick={save} disabled={saving || !name.trim()}>
          {saving ? "Saving..." : creating ? "Create variable" : "Save variable"}
        </Button>
        <Button variant="outline" onClick={onDone} disabled={saving}>
          Cancel
        </Button>
      </div>
    </Panel>
  );
}

export function VariablesPage({ onChanged }: { onChanged?: () => void }) {
  const { data, error, reload } = useLoad(() => quotingFetch<{ variables: Variable[] }>("variables"));
  const [editing, setEditing] = useState<Variable | "new" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function remove(v: Variable) {
    if (!window.confirm(`Delete the variable ${v.name}? Section bodies that reference it will print blank.`)) return;
    setActionError(null);
    try {
      await quotingFetch(`variables/${v.id}`, { method: "DELETE" });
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
        variable={editing === "new" ? null : editing}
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
      title="Variables"
      description="Named values that section bodies insert, such as your legal entity name or address."
      actions={
        <Button size="sm" onClick={() => setEditing("new")}>
          <Plus className="mr-1 h-4 w-4" />
          Add a variable
        </Button>
      }
    >
      <PageGuide content={PAGE_GUIDES.variables} inGuide={onChanged !== undefined} />
      {saved && !error && !actionError && <SavedNote>Variable changes saved.</SavedNote>}
      {(error || actionError) && <ErrorBox>{error ?? actionError}</ErrorBox>}
      {!data && !error && <Loading what="variables" />}
      {data && data.variables.length === 0 && <GuideLink>No variables exist yet. Add the first variable with the button above.</GuideLink>}
      {data && data.variables.length > 0 && (
        <div className="divide-y divide-border rounded-lg border border-border">
          {data.variables.map((v) => (
            <div key={v.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate font-mono text-sm text-foreground">{`{{${v.name}}}`}</p>
                <p className="truncate text-xs text-foreground-muted">{v.value || "Empty value"}</p>
              </div>
              <div className="flex items-center gap-2">
                {v.isBuiltin && <Badge variant="secondary">Built-in</Badge>}
                <Badge variant={v.active ? "success" : "secondary"}>{v.active ? "Active" : "Inactive"}</Badge>
                <Button size="sm" variant="outline" onClick={() => setEditing(v)}>
                  Edit
                </Button>
                <Button size="sm" variant="ghost" onClick={() => remove(v)}>
                  Delete
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
