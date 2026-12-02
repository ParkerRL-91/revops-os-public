"use client";

/**
 * Generic settings form renderer
 *
 * Renders an editable, validating form for any CONFIG_REGISTRY section from
 * its Zod schema alone (via the hand-rolled json-schema-lite descriptor) plus
 * optional uiHints — no bespoke React component per new section. Mirrors the
 * fetch/edit/save/toast UX of the existing hand-built tabs (e.g.
 * role-views-tab.tsx): GET on mount, local edit state, PUT on Save, a
 * transient "Saved" confirmation, and field-level validation errors surfaced
 * from the generic PUT route's `fieldErrors` response.
 *
 * Supports the ~6 field kinds the registry's section schemas actually use
 * (string, number, boolean, enum, array-of-string, record-of-primitive).
 * Any section whose fields aren't fully describable still renders the fields
 * that are (json-schema-lite silently omits the rest) — bespoke UX (like the
 * data-quality weight-sum meter) stays a hand-built tab by choice, not
 * because the generic panel can't get partway there.
 */

import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Check, AlertCircle, Settings2 } from "lucide-react";
import type { FieldSchemaLite } from "@/lib/config/json-schema-lite";

interface SectionSchemaResponse {
  key: string;
  description: string;
  adminOnly: boolean;
  uiHints: {
    title?: string;
    fields?: Record<string, { label?: string; helpText?: string; recordItemLabel?: string }>;
  } | null;
  fields: FieldSchemaLite[];
  /**
   * True when the section schema is a bare record/array (e.g. `features`)
   * rather than an object with named properties — the single field in
   * `fields` then binds to the section's WHOLE resolved value, not a nested
   * property keyed off the field name.
   */
  isWholeSectionField: boolean;
}

function titleCase(key: string): string {
  return key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());
}

export interface ConfigSectionPanelProps {
  /** Registered CONFIG_REGISTRY section key, e.g. "features". */
  sectionKey: string;
}

export function ConfigSectionPanel({ sectionKey }: ConfigSectionPanelProps) {
  const [schema, setSchema] = useState<SectionSchemaResponse | null>(null);
  const [value, setValue] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[] | undefined>>({});
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(false);
    Promise.all([
      fetch(`/api/settings/section/${sectionKey}/schema`).then((r) => {
        if (!r.ok) throw new Error("schema fetch failed");
        return r.json();
      }),
      fetch(`/api/settings/section/${sectionKey}`).then((r) => {
        if (!r.ok) throw new Error("value fetch failed");
        return r.json();
      }),
    ])
      .then(([schemaRes, valueRes]) => {
        if (cancelled) return;
        setSchema(schemaRes);
        setValue(valueRes);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sectionKey]);

  function setFieldValue(key: string, next: unknown) {
    if (schema?.isWholeSectionField) {
      setValue(next);
      return;
    }
    setValue((prev: unknown) => ({ ...((prev as Record<string, unknown>) ?? {}), [key]: next }));
  }

  async function handleSave() {
    if (!value) return;
    setSaving(true);
    setSaved(false);
    setFieldErrors({});
    try {
      const res = await fetch(`/api/settings/section/${sectionKey}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value),
      });
      const body = await res.json();
      if (!res.ok) {
        setFieldErrors(body.fieldErrors ?? {});
        return;
      }
      setValue(body);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch {
      // silent — matches existing tabs' fetch-failure handling
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <Card>
        <CardContent className="py-8 text-sm text-foreground-secondary">Loading...</CardContent>
      </Card>
    );
  }

  if (loadError || !schema || value === null || value === undefined) {
    return (
      <Card>
        <CardContent className="py-8 flex items-center gap-2 text-sm text-danger">
          <AlertCircle className="h-4 w-4" />
          Could not load settings for &quot;{sectionKey}&quot;.
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Settings2 className="h-4 w-4" />
            {schema.uiHints?.title ?? titleCase(schema.key)}
          </CardTitle>
          <CardDescription>{schema.description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {schema.fields.map((field) => (
            <ConfigField
              key={field.key}
              field={field}
              hint={schema.uiHints?.fields?.[field.key]}
              value={schema.isWholeSectionField ? value : (value as Record<string, unknown>)[field.key]}
              errors={fieldErrors[field.key]}
              onChange={(next) => setFieldValue(field.key, next)}
            />
          ))}

          <div className="flex items-center gap-3 pt-2">
            <Button onClick={handleSave} disabled={saving}>
              {saving ? "Saving..." : saved ? "Saved" : "Save"}
            </Button>
            {saved && (
              <span className="text-sm text-green-600 dark:text-green-400 flex items-center gap-1">
                <Check className="h-3.5 w-3.5" />
                Settings saved
              </span>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function ConfigField({
  field,
  hint,
  value,
  errors,
  onChange,
}: {
  field: FieldSchemaLite;
  hint?: { label?: string; helpText?: string; recordItemLabel?: string };
  value: unknown;
  errors?: string[];
  onChange: (next: unknown) => void;
}) {
  const label = hint?.label ?? titleCase(field.key);

  return (
    <div className="space-y-1.5">
      <Label htmlFor={field.key}>{label}</Label>
      {hint?.helpText && <p className="text-xs text-foreground-muted">{hint.helpText}</p>}

      {field.kind === "string" && (
        <Input
          id={field.key}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
        />
      )}

      {field.kind === "number" && (
        <Input
          id={field.key}
          type="number"
          min={field.min}
          max={field.max}
          step={field.isInt ? 1 : "any"}
          value={typeof value === "number" ? value : ""}
          onChange={(e) => {
            const num = field.isInt ? parseInt(e.target.value, 10) : parseFloat(e.target.value);
            onChange(Number.isFinite(num) ? num : field.default);
          }}
        />
      )}

      {field.kind === "boolean" && (
        <button
          id={field.key}
          type="button"
          role="switch"
          aria-checked={value === true}
          onClick={() => onChange(!(value === true))}
          className={`inline-flex h-6 w-11 items-center rounded-full transition-colors ${
            value === true ? "bg-accent" : "bg-background-tertiary"
          }`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
              value === true ? "translate-x-6" : "translate-x-1"
            }`}
          />
        </button>
      )}

      {field.kind === "enum" && (
        <select
          id={field.key}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
          className="flex h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
        >
          {(field.options ?? []).map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      )}

      {field.kind === "array" && (
        <ArrayField
          value={Array.isArray(value) ? (value as string[]) : []}
          onChange={onChange}
        />
      )}

      {field.kind === "record" && (
        <RecordField
          itemLabel={hint?.recordItemLabel ?? "Key"}
          value={
            value !== null && typeof value === "object" && !Array.isArray(value)
              ? (value as Record<string, unknown>)
              : {}
          }
          onChange={onChange}
        />
      )}

      {errors && errors.length > 0 && (
        <p className="text-xs text-danger flex items-center gap-1">
          <AlertCircle className="h-3 w-3" />
          {errors.join(", ")}
        </p>
      )}
    </div>
  );
}

function ArrayField({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
  const [draft, setDraft] = useState("");

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {value.map((item, i) => (
          <span
            key={`${item}-${i}`}
            className="inline-flex items-center gap-1 rounded-full bg-background-tertiary px-2.5 py-1 text-xs text-foreground"
          >
            {item}
            <button
              type="button"
              onClick={() => onChange(value.filter((_, idx) => idx !== i))}
              className="text-foreground-muted hover:text-foreground"
              aria-label={`Remove ${item}`}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <div className="flex gap-2">
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && draft.trim()) {
              e.preventDefault();
              onChange([...value, draft.trim()]);
              setDraft("");
            }
          }}
          placeholder="Add value and press Enter"
        />
      </div>
    </div>
  );
}

function RecordField({
  itemLabel,
  value,
  onChange,
}: {
  itemLabel: string;
  value: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
}) {
  const entries = Object.entries(value);

  return (
    <div className="space-y-2 rounded-lg border border-border-subtle p-3">
      {entries.length === 0 && (
        <p className="text-xs text-foreground-muted">No {itemLabel.toLowerCase()}s configured yet.</p>
      )}
      {entries.map(([k, v]) => (
        <div key={k} className="flex items-center justify-between gap-3">
          <span className="text-sm text-foreground font-mono">{k}</span>
          {typeof v === "boolean" ? (
            <button
              type="button"
              role="switch"
              aria-checked={v}
              onClick={() => onChange({ ...value, [k]: !v })}
              className={`inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                v ? "bg-accent" : "bg-background-tertiary"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                  v ? "translate-x-4" : "translate-x-1"
                }`}
              />
            </button>
          ) : (
            <Input
              className="w-40"
              value={typeof v === "string" ? v : String(v)}
              onChange={(e) => onChange({ ...value, [k]: e.target.value })}
            />
          )}
        </div>
      ))}
    </div>
  );
}
