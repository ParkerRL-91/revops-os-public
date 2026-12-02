"use client";

import { useEffect, useState, useCallback } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Plus, Pencil, Trash2, Layers, Globe, Save, X } from "lucide-react";
import { toast } from "sonner";
import type { CrmSchema } from "@/app/api/schema/route";

interface SegmentDef {
  id: string;
  name: string;
  type: "segment" | "territory";
  field: string;
  operator: "lt" | "gte" | "eq" | "between";
  value: string;
  display_order: number;
  color: string;
  object_type?: string | null;
  rules?: { match: "all" | "any"; rules: { field: string; operator: string; value?: string | number }[] } | null;
  description?: string | null;
  status?: string | null;
}

const OBJECT_TYPES = ["deals", "contacts", "companies", "tickets", "line_items"];

const OPERATOR_LABELS: Record<string, string> = {
  lt: "Less than",
  gte: "Greater than or equal to",
  eq: "Equals",
  between: "Between",
};

const SEGMENT_COLORS = [
  "#22c55e", "#3b82f6", "#8b5cf6", "#f59e0b", "#ef4444",
  "#06b6d4", "#ec4899", "#14b8a6", "#f97316", "#6366f1",
];

const COMMON_FIELDS = [
  { value: "amount", label: "Deal Amount (ACV)" },
  { value: "hs_analytics_source", label: "Lead Source" },
  { value: "territory", label: "Territory (custom)" },
  { value: "hs_deal_type", label: "Deal Type" },
  { value: "hubspot_owner_id", label: "Deal Owner" },
  { value: "customer_segment", label: "Customer Segment (custom)" },
  { value: "hs_owner_region", label: "Owner Region" },
];

const DEFAULT_ACV_PRESETS: Omit<SegmentDef, "id">[] = [
  { name: "SMB", type: "segment", field: "amount", operator: "lt", value: "20000", display_order: 0, color: "#22c55e" },
  { name: "Mid-Market", type: "segment", field: "amount", operator: "between", value: "20000:100000", display_order: 1, color: "#3b82f6" },
  { name: "Enterprise", type: "segment", field: "amount", operator: "gte", value: "100000", display_order: 2, color: "#8b5cf6" },
];

function describeRule(def: SegmentDef): string {
  const fieldLabel = COMMON_FIELDS.find((f) => f.value === def.field)?.label ?? def.field;
  switch (def.operator) {
    case "lt":
      return `${fieldLabel} < ${formatThreshold(def.value)}`;
    case "gte":
      return `${fieldLabel} >= ${formatThreshold(def.value)}`;
    case "eq":
      return `${fieldLabel} = "${def.value}"`;
    case "between": {
      const [min, max] = def.value.split(":");
      return `${fieldLabel} >= ${formatThreshold(min)} and < ${formatThreshold(max)}`;
    }
    default:
      return `${def.field} ${def.operator} ${def.value}`;
  }
}

function formatThreshold(val: string): string {
  const n = parseFloat(val);
  if (isNaN(n)) return val;
  if (n >= 1000) return `$${(n / 1000).toFixed(0)}K`;
  return `$${n}`;
}

interface EditingState {
  id?: string;
  name: string;
  type: "segment" | "territory";
  field: string;
  operator: "lt" | "gte" | "eq" | "between";
  value: string;
  valueTo: string; // for "between" — second bound
  color: string;
  objectType: string;
  /** Advanced: raw JSON text for a compound rules FilterGroup. Empty = legacy single-rule mode. */
  rulesJson: string;
}

function emptyEditState(type: "segment" | "territory"): EditingState {
  return {
    name: "",
    type,
    field: type === "segment" ? "amount" : "territory",
    operator: type === "segment" ? "lt" : "eq",
    value: "",
    valueTo: "",
    color: SEGMENT_COLORS[0],
    objectType: "deals",
    rulesJson: "",
  };
}

export function SegmentationTab() {
  const [definitions, setDefinitions] = useState<SegmentDef[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [saving, setSaving] = useState(false);
  const [schema, setSchema] = useState<CrmSchema | null>(null);

  const fetchDefs = useCallback(() => {
    fetch("/api/segments")
      .then((r) => r.json())
      .then((data) => setDefinitions(data.definitions ?? []))
      .catch(() => toast.error("Failed to load segment definitions"))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { fetchDefs(); }, [fetchDefs]);

  // Field picker source: the org's real properties per object type, so a
  // dimension over a non-deal object (contacts, companies, ...) offers real
  // fields instead of the deal-only COMMON_FIELDS list. Falls back to
  // COMMON_FIELDS if the schema fetch fails or returns nothing for the
  // selected object type.
  useEffect(() => {
    fetch("/api/schema")
      .then((r) => r.json())
      .then((data: CrmSchema) => setSchema(data.properties ? data : null))
      .catch(() => setSchema(null));
  }, []);

  const fieldOptionsFor = useCallback(
    (objectType: string) => {
      const fromSchema = schema?.properties[objectType];
      if (fromSchema && fromSchema.length > 0) {
        return fromSchema.map((p) => ({ value: p.name, label: p.label }));
      }
      return COMMON_FIELDS;
    },
    [schema]
  );

  const segments = definitions.filter((d) => d.type === "segment");
  const territories = definitions.filter((d) => d.type === "territory");

  async function handleSave() {
    if (!editing) return;
    if (!editing.name.trim()) {
      toast.error("Name is required");
      return;
    }
    if (!editing.value.trim()) {
      toast.error("Value/threshold is required");
      return;
    }

    let rules: unknown = undefined;
    if (editing.rulesJson.trim()) {
      try {
        rules = JSON.parse(editing.rulesJson);
      } catch {
        toast.error("Compound rules must be valid JSON");
        return;
      }
    }

    setSaving(true);
    const combinedValue =
      editing.operator === "between"
        ? `${editing.value}:${editing.valueTo}`
        : editing.value;

    const nextOrder = definitions.filter((d) => d.type === editing.type).length;

    const payload = {
      id: editing.id,
      name: editing.name.trim(),
      type: editing.type,
      field: editing.field,
      operator: editing.operator,
      value: combinedValue,
      displayOrder: nextOrder,
      color: editing.color,
      // Additive: omitted (undefined) fields are never sent, so a segment
      // saved with the default objectType ("deals") and no compound rules
      // still writes the exact legacy row shape (rules/description/status
      // NULL) that classifyDealEffective treats as the legacy fast path.
      objectType: editing.objectType !== "deals" ? editing.objectType : undefined,
      rules,
    };

    try {
      const method = editing.id ? "PUT" : "POST";
      const res = await fetch("/api/segments", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || "Save failed");
      }
      toast.success(editing.id ? "Segment updated" : "Segment created");
      setEditing(null);
      fetchDefs();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    try {
      const res = await fetch(`/api/segments?id=${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Delete failed");
      toast.success("Segment removed");
      fetchDefs();
    } catch {
      toast.error("Failed to delete segment");
    }
  }

  async function applyPresets() {
    setSaving(true);
    try {
      for (const preset of DEFAULT_ACV_PRESETS) {
        await fetch("/api/segments", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(preset),
        });
      }
      toast.success("Default ACV segments created");
      fetchDefs();
    } catch {
      toast.error("Failed to create presets");
    } finally {
      setSaving(false);
    }
  }

  function startEdit(def: SegmentDef) {
    const isBetween = def.operator === "between";
    const [val, valTo] = isBetween ? def.value.split(":") : [def.value, ""];
    setEditing({
      id: def.id,
      name: def.name,
      type: def.type as "segment" | "territory",
      field: def.field,
      operator: def.operator as EditingState["operator"],
      value: val,
      valueTo: valTo,
      color: def.color,
      objectType: def.object_type ?? "deals",
      rulesJson: def.rules ? JSON.stringify(def.rules, null, 2) : "",
    });
  }

  function renderSection(
    title: string,
    icon: React.ReactNode,
    items: SegmentDef[],
    type: "segment" | "territory"
  ) {
    return (
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                {icon}
                {title}
              </CardTitle>
              <CardDescription className="text-xs mt-1">
                {type === "segment"
                  ? "Define segments by deal amount bands or custom HubSpot properties."
                  : "Define territories by region field or custom property values."}
              </CardDescription>
            </div>
            <div className="flex gap-2">
              {type === "segment" && items.length === 0 && (
                <Button variant="outline" size="sm" onClick={applyPresets} disabled={saving}>
                  Apply ACV Defaults
                </Button>
              )}
              <Button
                size="sm"
                onClick={() => setEditing(emptyEditState(type))}
                className="gap-1"
              >
                <Plus className="h-3.5 w-3.5" />
                Add {type === "segment" ? "Segment" : "Territory"}
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {items.length === 0 && !editing ? (
            <p className="text-sm text-foreground-muted py-4 text-center">
              No {type === "segment" ? "segments" : "territories"} defined.
              {type === "segment" && " Click 'Apply ACV Defaults' for a quick start."}
            </p>
          ) : (
            <div className="space-y-1">
              {items.map((def) => (
                <div
                  key={def.id}
                  className="flex items-center gap-3 rounded-lg border border-border-subtle p-3 hover:bg-surface-hover"
                >
                  <div
                    className="h-3 w-3 rounded-full shrink-0"
                    style={{ backgroundColor: def.color }}
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-foreground">{def.name}</p>
                    <p className="text-xs text-foreground-muted truncate">
                      {describeRule(def)}
                    </p>
                  </div>
                  <div className="flex gap-1 shrink-0">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 p-0"
                      onClick={() => startEdit(def)}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 p-0 text-danger hover:text-danger"
                      onClick={() => handleDelete(def.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-accent border-t-transparent" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {renderSection("Segments", <Layers className="h-4 w-4 text-accent" />, segments, "segment")}
      {renderSection("Territories", <Globe className="h-4 w-4 text-accent" />, territories, "territory")}

      {/* Edit/Create Form */}
      {editing && (
        <Card className="border-accent">
          <CardHeader>
            <CardTitle className="text-sm font-semibold">
              {editing.id ? "Edit" : "New"} {editing.type === "segment" ? "Segment" : "Territory"}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {/* Name */}
              <div>
                <label className="block text-xs font-medium text-foreground-secondary mb-1">
                  Name
                </label>
                <input
                  type="text"
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  placeholder="e.g., Enterprise"
                  className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent-muted"
                />
              </div>

              {/* Object Type */}
              <div>
                <label className="block text-xs font-medium text-foreground-secondary mb-1">
                  Object Type
                </label>
                <select
                  value={editing.objectType}
                  onChange={(e) => setEditing({ ...editing, objectType: e.target.value })}
                  className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent-muted"
                >
                  {OBJECT_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>

              {/* Field */}
              <div>
                <label className="block text-xs font-medium text-foreground-secondary mb-1">
                  HubSpot Property
                </label>
                <select
                  value={editing.field}
                  onChange={(e) => setEditing({ ...editing, field: e.target.value })}
                  className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent-muted"
                >
                  {fieldOptionsFor(editing.objectType).map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Operator */}
              <div>
                <label className="block text-xs font-medium text-foreground-secondary mb-1">
                  Operator
                </label>
                <select
                  value={editing.operator}
                  onChange={(e) =>
                    setEditing({
                      ...editing,
                      operator: e.target.value as EditingState["operator"],
                    })
                  }
                  className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent-muted"
                >
                  {Object.entries(OPERATOR_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>

              {/* Value */}
              <div>
                <label className="block text-xs font-medium text-foreground-secondary mb-1">
                  {editing.operator === "between" ? "Min Value" : "Value / Threshold"}
                </label>
                <input
                  type="text"
                  value={editing.value}
                  onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                  placeholder={editing.operator === "eq" ? "e.g., Americas" : "e.g., 20000"}
                  className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent-muted"
                />
              </div>

              {/* Value To (for between) */}
              {editing.operator === "between" && (
                <div>
                  <label className="block text-xs font-medium text-foreground-secondary mb-1">
                    Max Value
                  </label>
                  <input
                    type="text"
                    value={editing.valueTo}
                    onChange={(e) => setEditing({ ...editing, valueTo: e.target.value })}
                    placeholder="e.g., 100000"
                    className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent-muted"
                  />
                </div>
              )}

              {/* Color */}
              <div>
                <label className="block text-xs font-medium text-foreground-secondary mb-1">
                  Color
                </label>
                <div className="flex gap-1.5 flex-wrap">
                  {SEGMENT_COLORS.map((c) => (
                    <button
                      key={c}
                      onClick={() => setEditing({ ...editing, color: c })}
                      className={`h-6 w-6 rounded-full border-2 transition-all ${
                        editing.color === c ? "border-foreground scale-110" : "border-transparent"
                      }`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </div>
            </div>

            {/* Advanced: compound rules — reuses the shared rules module's
                FilterGroup shape ({ match: "all"|"any", rules: [...] }).
                Leave empty to classify via the field/operator/value above. */}
            <div className="mt-4">
              <label className="block text-xs font-medium text-foreground-secondary mb-1">
                Advanced: Compound Rules (optional, JSON)
              </label>
              <textarea
                value={editing.rulesJson}
                onChange={(e) => setEditing({ ...editing, rulesJson: e.target.value })}
                placeholder='{"match":"all","rules":[{"field":"industry","operator":"eq","value":"Software"},{"field":"employees","operator":"gte","value":500}]}'
                rows={3}
                className="w-full rounded-md border border-border bg-surface px-3 py-2 text-xs font-mono focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent-muted"
              />
              <p className="text-xs text-foreground-muted mt-1">
                When set, this overrides the Field/Operator/Value above with a compound AND/OR condition.
              </p>
            </div>

            <div className="flex gap-2 mt-4">
              <Button size="sm" onClick={handleSave} disabled={saving} className="gap-1">
                <Save className="h-3.5 w-3.5" />
                {saving ? "Saving..." : "Save"}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setEditing(null)}
                className="gap-1"
              >
                <X className="h-3.5 w-3.5" />
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
