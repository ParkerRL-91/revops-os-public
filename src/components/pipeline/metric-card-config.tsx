"use client";

import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { X, Plus, Trash2, Save } from "lucide-react";
import type { PipelineMetricCard } from "@/hooks/use-pipeline-metrics";
import {
  DEAL_FIELD_DEFINITIONS,
  getOperatorsForType,
  type FieldDefinition,
  type OperatorDef,
} from "@/lib/filters/operators";

const AGGREGATIONS = [
  { value: "sum", label: "Sum" },
  { value: "avg", label: "Average" },
  { value: "count", label: "Count" },
  { value: "min", label: "Min" },
  { value: "max", label: "Max" },
  { value: "weighted_pipeline", label: "Weighted Pipeline (amount x probability)" },
] as const;

// Map field names to their type for operator selection
const FIELD_TYPE_MAP = new Map<string, string>(
  DEAL_FIELD_DEFINITIONS.map((f) => [f.name, f.type])
);

// Fields that are enums (should show dropdown values instead of text input)
const ENUM_FIELDS = new Set(
  DEAL_FIELD_DEFINITIONS.filter((f) => f.type === "enumeration").map((f) => f.name)
);

interface FilterState {
  field: string;
  op: string;
  value: string | string[];
}

interface MetricCardConfigProps {
  card: PipelineMetricCard;
  onSave: (updated: PipelineMetricCard) => void;
  onDelete: () => void;
  onClose: () => void;
}

const inputClasses = "rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-foreground focus:border-accent focus:outline-none focus:ring-1 focus:ring-ring transition-colors";
const selectClasses = "rounded-md border border-border bg-surface px-2 py-1.5 text-xs text-foreground focus:border-accent focus:outline-none focus:ring-1 focus:ring-ring transition-colors";

export function MetricCardConfig({ card, onSave, onDelete, onClose }: MetricCardConfigProps) {
  const [title, setTitle] = useState(card.title);
  const [field, setField] = useState(card.field);
  const [aggregation, setAggregation] = useState(card.aggregation);
  const [filters, setFilters] = useState<FilterState[]>(
    card.filters.map((f) => ({
      field: f.field,
      op: (f as FilterState).op || "eq",
      value: (f as FilterState).value || (f as { value: string }).value || "",
    }))
  );

  const [fieldOptions, setFieldOptions] = useState<Record<string, { value: string; label: string }[]>>({});

  useEffect(() => {
    fetch("/api/schema/properties?objectType=deals")
      .then((r) => r.json())
      .then((data) => {
        if (data.fieldOptions) setFieldOptions(data.fieldOptions);
      })
      .catch(() => {});
  }, []);

  const addFilter = () =>
    setFilters((f) => [...f, { field: "dealstage", op: "eq", value: "" }]);

  const removeFilter = (idx: number) =>
    setFilters((f) => f.filter((_, i) => i !== idx));

  const updateFilter = useCallback((idx: number, updates: Partial<FilterState>) => {
    setFilters((prev) =>
      prev.map((item, i) => {
        if (i !== idx) return item;
        const updated = { ...item, ...updates };
        if (updates.field && updates.field !== item.field) {
          const newType = FIELD_TYPE_MAP.get(updates.field) || "string";
          const ops = getOperatorsForType(newType);
          updated.op = ops[0].value;
          updated.value = "";
        }
        if (updates.op) {
          const ops = getOperatorsForType(
            FIELD_TYPE_MAP.get(updated.field) || "string"
          );
          const opDef = ops.find((o) => o.value === updates.op);
          if (opDef && !opDef.needsValue) {
            updated.value = "";
          }
          if (opDef?.multiValue && typeof updated.value === "string") {
            updated.value = updated.value ? [updated.value] : [];
          }
          if (!opDef?.multiValue && Array.isArray(updated.value)) {
            updated.value = updated.value[0] || "";
          }
        }
        return updated;
      })
    );
  }, []);

  const handleSave = () => {
    const validFilters = filters.filter((f) => {
      if (f.op === "is_null" || f.op === "is_not_null") return true;
      if (Array.isArray(f.value)) return f.value.length > 0;
      return f.value !== "";
    });
    onSave({
      ...card,
      title,
      field,
      aggregation,
      filters: validFilters as PipelineMetricCard["filters"],
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-overlay backdrop-blur-sm" onClick={onClose} />
      <div className="relative z-10 w-full max-w-lg rounded-xl bg-surface-elevated shadow-2xl border border-border">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <h3 className="text-sm font-semibold text-foreground">Configure Metric Card</h3>
          <button onClick={onClose} className="rounded p-1 text-foreground-muted hover:bg-surface-hover hover:text-foreground-secondary transition-colors">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="px-5 py-4 space-y-4">
          {/* Title */}
          <div>
            <label className="text-xs font-medium text-foreground-secondary">Title</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className={`mt-1 w-full ${inputClasses}`}
              placeholder="e.g. Total Pipeline"
            />
          </div>

          {/* Field + Aggregation */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-foreground-secondary">Field</label>
              <select
                value={field}
                onChange={(e) => setField(e.target.value)}
                className={`mt-1 w-full ${inputClasses}`}
              >
                {DEAL_FIELD_DEFINITIONS.map((f: FieldDefinition) => (
                  <option key={f.name} value={f.name}>{f.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs font-medium text-foreground-secondary">Aggregation</label>
              <select
                value={aggregation}
                onChange={(e) => setAggregation(e.target.value as PipelineMetricCard["aggregation"])}
                className={`mt-1 w-full ${inputClasses}`}
              >
                {AGGREGATIONS.map((a) => (
                  <option key={a.value} value={a.value}>{a.label}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Filters */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-medium text-foreground-secondary">Filters</label>
              <button
                onClick={addFilter}
                className="flex items-center gap-1 text-xs text-accent hover:text-accent-hover transition-colors"
              >
                <Plus className="h-3 w-3" /> Add Filter
              </button>
            </div>
            {filters.length === 0 && (
              <p className="text-xs text-foreground-muted italic">No filters — showing all deals</p>
            )}
            <div className="space-y-2">
              {filters.map((f, idx) => {
                const fieldType = FIELD_TYPE_MAP.get(f.field) || "string";
                const operators = getOperatorsForType(fieldType);
                const currentOp = operators.find((o) => o.value === f.op) || operators[0];
                const isEnumField = ENUM_FIELDS.has(f.field);
                const options = fieldOptions[f.field] || [];

                return (
                  <FilterRow
                    key={idx}
                    filter={f}
                    operators={operators}
                    currentOp={currentOp}
                    isEnumField={isEnumField}
                    options={options}
                    onFieldChange={(val) => updateFilter(idx, { field: val })}
                    onOpChange={(val) => updateFilter(idx, { op: val })}
                    onValueChange={(val) => updateFilter(idx, { value: val })}
                    onRemove={() => removeFilter(idx)}
                  />
                );
              })}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-border px-5 py-3">
          <Button variant="ghost" size="sm" className="text-danger hover:text-danger hover:bg-danger-muted gap-1" onClick={onDelete}>
            <Trash2 className="h-3.5 w-3.5" /> Remove
          </Button>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
            <Button size="sm" className="gap-1" onClick={handleSave}>
              <Save className="h-3.5 w-3.5" /> Save
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Filter Row Component ────────────────────────────────────────

interface FilterRowProps {
  filter: FilterState;
  operators: OperatorDef[];
  currentOp: OperatorDef;
  isEnumField: boolean;
  options: { value: string; label: string }[];
  onFieldChange: (val: string) => void;
  onOpChange: (val: string) => void;
  onValueChange: (val: string | string[]) => void;
  onRemove: () => void;
}

function FilterRow({
  filter,
  operators,
  currentOp,
  isEnumField,
  options,
  onFieldChange,
  onOpChange,
  onValueChange,
  onRemove,
}: FilterRowProps) {
  const showValueInput = currentOp.needsValue;
  const isMultiValue = currentOp.multiValue;

  return (
    <div className="flex items-start gap-1.5">
      {/* Field selector */}
      <select
        value={filter.field}
        onChange={(e) => onFieldChange(e.target.value)}
        className={`w-[130px] ${selectClasses}`}
      >
        {DEAL_FIELD_DEFINITIONS.map((df: FieldDefinition) => (
          <option key={df.name} value={df.name}>{df.label}</option>
        ))}
      </select>

      {/* Operator selector */}
      <select
        value={filter.op}
        onChange={(e) => onOpChange(e.target.value)}
        className={`w-[110px] ${selectClasses}`}
      >
        {operators.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>

      {/* Value input */}
      {showValueInput && (
        <>
          {isEnumField && options.length > 0 ? (
            isMultiValue ? (
              <div className="flex-1">
                <select
                  multiple
                  value={Array.isArray(filter.value) ? filter.value : []}
                  onChange={(e) => {
                    const selected = Array.from(e.target.selectedOptions).map((o) => o.value);
                    onValueChange(selected);
                  }}
                  className={`w-full ${selectClasses}`}
                  size={Math.min(options.length, 4)}
                >
                  {options.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
                <p className="mt-0.5 text-[10px] text-foreground-muted">Hold Cmd/Ctrl for multiple</p>
              </div>
            ) : (
              <select
                value={String(filter.value)}
                onChange={(e) => onValueChange(e.target.value)}
                className={`flex-1 ${selectClasses}`}
              >
                <option value="">Select…</option>
                {options.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            )
          ) : (
            <input
              type={FIELD_TYPE_MAP.get(filter.field) === "number" ? "number" : "text"}
              value={String(filter.value)}
              onChange={(e) => onValueChange(e.target.value)}
              placeholder="value"
              className={`flex-1 ${selectClasses}`}
            />
          )}
        </>
      )}

      <button onClick={onRemove} className="mt-1 text-foreground-muted hover:text-danger transition-colors">
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
