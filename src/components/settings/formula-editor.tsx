"use client";

/**
 * Formula editor with live DSL validation
 *
 * Edits a single formula string against the safe formula DSL
 * (src/lib/formula/, tokenizer + Pratt parser + interpreter, no
 * eval/new Function anywhere). Validation runs client-side on every
 * keystroke via `evaluateFormula` against a sample context (the same
 * MonthlyOutput-shaped fields the forecast engine evaluates custom metrics
 * against, see src/lib/forecast/drivers.ts evaluateCustomMetrics) so a bad
 * expression is caught before Save ever sends it to the generic settings
 * route, which re-validates server-side regardless.
 */

import { useMemo } from "react";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import { evaluateFormula, type FormulaContext } from "@/lib/formula";

export interface FormulaEditorProps {
  value: string;
  onChange: (next: string) => void;
  /** Sample context the formula is test-evaluated against for live feedback. */
  sampleContext: FormulaContext;
  placeholder?: string;
}

export function FormulaEditor({ value, onChange, sampleContext, placeholder }: FormulaEditorProps) {
  const result = useMemo(() => {
    if (!value.trim()) return null;
    return evaluateFormula(value, sampleContext);
  }, [value, sampleContext]);

  return (
    <div className="space-y-1.5">
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder ?? "e.g. revenueTotal / arrTotal"}
        className="flex h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm text-foreground placeholder:text-foreground-muted focus:outline-none focus:ring-2 focus:ring-ring"
      />
      {result && (
        <p
          className={`text-xs flex items-center gap-1.5 ${
            result.ok ? "text-green-600 dark:text-green-400" : "text-danger"
          }`}
        >
          {result.ok ? (
            <>
              <CheckCircle2 className="h-3.5 w-3.5" />
              Valid — evaluates to {formatPreviewValue(result.value)} against a sample row
            </>
          ) : (
            <>
              <AlertCircle className="h-3.5 w-3.5" />
              {result.error}
            </>
          )}
        </p>
      )}
    </div>
  );
}

function formatPreviewValue(value: string | number | boolean | null): string {
  if (value === null) return "null";
  if (typeof value === "number") return Number.isFinite(value) ? value.toLocaleString() : String(value);
  return String(value);
}

/** True only when the formula is non-empty and parses/evaluates cleanly against `sampleContext`. */
export function isFormulaValid(formula: string, sampleContext: FormulaContext): boolean {
  if (!formula.trim()) return false;
  return evaluateFormula(formula, sampleContext).ok;
}
