"use client";

/**
 * Shared filter-group rule builder
 *
 * Edits a `FilterGroup` (src/lib/rules) — the same condition-tree shape
 * evaluated both in-memory (`evaluateInMemory`, deal/rule classification)
 * and compiled to SQL (`compileToSql`), so a rule built here behaves
 * identically wherever it's later consumed (bookings classification,
 * revenue-category classification, segments). Reused by the bookings rule
 * builder and available to any future FilterGroup editor rather than a
 * bespoke rule UI per feature.
 */

import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { FilterGroup, FilterRule, RuleOperator } from "@/lib/rules";

const OPERATOR_OPTIONS: { value: RuleOperator; label: string }[] = [
  { value: "eq", label: "equals" },
  { value: "neq", label: "does not equal" },
  { value: "contains", label: "contains" },
  { value: "gt", label: "greater than" },
  { value: "gte", label: "greater than or equal to" },
  { value: "lt", label: "less than" },
  { value: "lte", label: "less than or equal to" },
  { value: "is_empty", label: "is empty" },
  { value: "is_not_empty", label: "is not empty" },
];

const VALUELESS_OPERATORS: RuleOperator[] = ["is_empty", "is_not_empty"];

export interface FieldOption {
  value: string;
  label: string;
}

export interface RuleBuilderProps {
  value: FilterGroup;
  onChange: (next: FilterGroup) => void;
  /** Property picker options, e.g. seeded from schemaSnapshot. Falls back to free text when empty. */
  fieldOptions?: FieldOption[];
}

function emptyRule(fieldOptions?: FieldOption[]): FilterRule {
  return { field: fieldOptions?.[0]?.value ?? "", operator: "eq", value: "" };
}

export function RuleBuilder({ value, onChange, fieldOptions }: RuleBuilderProps) {
  function updateRule(index: number, patch: Partial<FilterRule>) {
    const rules = value.rules.map((r, i) => (i === index ? { ...r, ...patch } : r));
    onChange({ ...value, rules });
  }

  function removeRule(index: number) {
    onChange({ ...value, rules: value.rules.filter((_, i) => i !== index) });
  }

  function addRule() {
    onChange({ ...value, rules: [...value.rules, emptyRule(fieldOptions)] });
  }

  return (
    <div className="space-y-2 rounded-lg border border-border-subtle p-3">
      <div className="flex items-center gap-2 text-xs text-foreground-secondary">
        <span>Match</span>
        <select
          value={value.match}
          onChange={(e) => onChange({ ...value, match: e.target.value as "all" | "any" })}
          className="h-7 rounded-md border border-border bg-surface px-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
        >
          <option value="all">all (AND)</option>
          <option value="any">any (OR)</option>
        </select>
        <span>of the following rules</span>
      </div>

      {value.rules.length === 0 && (
        <p className="text-xs text-foreground-muted py-1">No rules yet — matches everything.</p>
      )}

      <div className="space-y-2">
        {value.rules.map((rule, i) => (
          <div key={i} className="flex items-center gap-2">
            {fieldOptions && fieldOptions.length > 0 ? (
              <select
                value={rule.field}
                onChange={(e) => updateRule(i, { field: e.target.value })}
                className="h-8 flex-1 rounded-md border border-border bg-surface px-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                {!fieldOptions.some((f) => f.value === rule.field) && rule.field && (
                  <option value={rule.field}>{rule.field}</option>
                )}
                {fieldOptions.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                value={rule.field}
                onChange={(e) => updateRule(i, { field: e.target.value })}
                placeholder="field"
                className="h-8 flex-1"
              />
            )}

            <select
              value={rule.operator}
              onChange={(e) => updateRule(i, { operator: e.target.value as RuleOperator })}
              className="h-8 w-44 rounded-md border border-border bg-surface px-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            >
              {OPERATOR_OPTIONS.map((op) => (
                <option key={op.value} value={op.value}>
                  {op.label}
                </option>
              ))}
            </select>

            {!VALUELESS_OPERATORS.includes(rule.operator) && (
              <Input
                value={rule.value !== undefined ? String(rule.value) : ""}
                onChange={(e) => updateRule(i, { value: e.target.value })}
                placeholder="value"
                className="h-8 flex-1"
              />
            )}

            <button
              type="button"
              onClick={() => removeRule(i)}
              aria-label="Remove rule"
              className="text-foreground-muted hover:text-danger p-1"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>

      <Button type="button" variant="outline" size="sm" onClick={addRule} className="mt-1">
        <Plus className="h-3.5 w-3.5 mr-1.5" />
        Add rule
      </Button>
    </div>
  );
}
