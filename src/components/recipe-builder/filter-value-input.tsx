"use client";

import { useEffect, useState } from "react";
import { apiErrorMessages, validateFilterValue, type ValueControl } from "./wizard-logic";

const LABELED_PROPERTIES = new Set(["dealstage", "pipeline", "hubspot_owner_id"]);

interface Option {
  value: string;
  label: string;
}

const INPUT = "rounded-lg border border-border px-2 py-1.5 text-xs flex-1 min-w-0";

/** Distinct stored values of an enumeration property, from the existing schema endpoint. */
function useEnumOptions(objectType: string, property: string, enabled: boolean) {
  const [state, setState] = useState<{ key: string; options: Option[] | null; error: string | null }>({
    key: "",
    options: null,
    error: null,
  });
  const key = `${objectType}.${property}`;

  useEffect(() => {
    if (!enabled || !objectType || !property) return;
    let cancelled = false;
    (async () => {
      try {
        // Stage, pipeline and owner values are IDs; only the all-fields response maps them to labels.
        const labeled = LABELED_PROPERTIES.has(property);
        const res = await fetch(
          labeled
            ? `/api/schema/properties?objectType=${encodeURIComponent(objectType)}`
            : `/api/schema/properties?objectType=${encodeURIComponent(objectType)}&field=${encodeURIComponent(property)}`
        );
        const text = await res.text();
        let parsed: unknown = null;
        let parseFailed = false;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          parseFailed = true;
        }
        if (!res.ok) {
          throw new Error(apiErrorMessages(parsed ?? {}, `HTTP ${res.status}`).join("; "));
        }
        if (parseFailed || parsed === null || typeof parsed !== "object") {
          throw new Error("The values response was not valid JSON.");
        }
        const body = parsed as { fieldOptions?: Record<string, Option[]>; options?: Option[] };
        if (!cancelled) setState({ key, options: (labeled ? body.fieldOptions?.[property] : body.options) ?? [], error: null });
      } catch (err) {
        if (!cancelled) {
          setState({ key, options: null, error: err instanceof Error ? err.message : "Unknown error" });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, objectType, property, key]);

  const ready = state.key === key;
  return { options: ready ? state.options : null, error: ready ? state.error : null, loading: enabled && !ready };
}

interface Props {
  control: ValueControl;
  value: string | string[];
  onChange: (value: string | string[]) => void;
  objectType: string;
  property: string;
}

export function FilterValueInput({ control, value, onChange, objectType, property }: Props) {
  const isEnum = control === "enum" || control === "enum-multi";
  const { options, error, loading } = useEnumOptions(objectType, property, isEnum);
  const text = Array.isArray(value) ? value.join(",") : value;
  const parts = text.split(",");
  const problem = text === "" ? null : validateFilterValue(control, value);
  const listValues = Array.isArray(value) ? value.map(String) : parts.map((p) => p.trim()).filter(Boolean);

  if (control === "none") return null;

  const known = new Set((options ?? []).map((o) => o.value));
  const staleValues =
    isEnum && options && options.length > 0
      ? (control === "enum" ? (text === "" ? [] : [text]) : listValues).filter((v) => !known.has(v))
      : [];

  let input: React.ReactNode;
  if (control === "date") {
    input = <input type="date" aria-label="Date" value={text} onChange={(e) => onChange(e.target.value)} className={INPUT} />;
  } else if (control === "date-range") {
    input = (
      <>
        <input
          type="date"
          aria-label="Start date"
          value={parts[0] ?? ""}
          onChange={(e) => onChange(`${e.target.value},${parts[1] ?? ""}`)}
          className={INPUT}
        />
        <input
          type="date"
          aria-label="End date"
          value={parts[1] ?? ""}
          onChange={(e) => onChange(`${parts[0] ?? ""},${e.target.value}`)}
          className={INPUT}
        />
      </>
    );
  } else if (control === "number" || control === "days") {
    input = (
      <input
        type="number"
        aria-label={control === "days" ? "Number of days" : "Number"}
        value={text}
        min={control === "days" ? 1 : undefined}
        max={control === "days" ? 36500 : undefined}
        step={control === "days" ? 1 : "any"}
        onChange={(e) => onChange(e.target.value)}
        placeholder={control === "days" ? "Days" : "Number"}
        className={INPUT}
      />
    );
  } else if (control === "number-range") {
    input = (
      <>
        <input
          type="number"
          step="any"
          aria-label="From"
          value={parts[0] ?? ""}
          onChange={(e) => onChange(`${e.target.value},${parts[1] ?? ""}`)}
          className={INPUT}
        />
        <input
          type="number"
          step="any"
          aria-label="To"
          value={parts[1] ?? ""}
          onChange={(e) => onChange(`${parts[0] ?? ""},${e.target.value}`)}
          className={INPUT}
        />
      </>
    );
  } else if (control === "boolean") {
    input = (
      <select aria-label="Value" value={text} onChange={(e) => onChange(e.target.value)} className={INPUT}>
        <option value="">Choose...</option>
        <option value="true">Yes (true)</option>
        <option value="false">No (false)</option>
      </select>
    );
  } else if (isEnum && options && options.length > 0) {
    if (control === "enum") {
      input = (
        <select aria-label="Value" value={text} onChange={(e) => onChange(e.target.value)} className={INPUT}>
          <option value="">Choose...</option>
          {text !== "" && !known.has(text) && <option value={text}>{`${text} (no longer available)`}</option>}
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      );
    } else {
      const chosen = new Set(listValues);
      const stale = listValues.filter((v) => !known.has(v));
      input = (
        <div className="flex flex-wrap gap-1.5 flex-1 min-w-0 max-h-32 overflow-auto" role="group" aria-label="Values">
          {[...options, ...stale.map((v) => ({ value: v, label: `${v} (no longer available)` }))].map((o) => {
            const on = chosen.has(o.value);
            return (
              <button
                key={o.value}
                type="button"
                aria-pressed={on}
                onClick={() => {
                  const next = new Set(chosen);
                  if (on) next.delete(o.value);
                  else next.add(o.value);
                  onChange([...next]);
                }}
                className={`rounded-md border px-2 py-1 text-xs ${
                  on ? "border-accent bg-accent-light text-accent" : "border-border text-foreground-secondary"
                }`}
              >
                {o.label}
              </button>
            );
          })}
        </div>
      );
    }
  } else {
    input = (
      <input
        type="text"
        aria-label="Value"
        value={text}
        onChange={(e) => onChange(e.target.value)}
        placeholder={control === "enum-multi" || control === "list-text" ? "Comma-separated values" : "Value"}
        className={INPUT}
      />
    );
  }

  return (
    <div className="flex flex-col gap-1 flex-1 min-w-0">
      <div className="flex items-center gap-2">{input}</div>
      {isEnum && loading && <span className="text-[10px] text-foreground-muted">Loading values...</span>}
      {isEnum && error && (
        <span role="alert" className="text-[10px] text-danger">
          Could not load values for this property ({error}). Type the value instead.
        </span>
      )}
      {isEnum && !loading && !error && options && options.length === 0 && (
        <span className="text-[10px] text-foreground-muted">
          No values are stored for this property yet. Type the value instead.
        </span>
      )}
      {staleValues.length > 0 && (
        <span role="alert" className="text-[10px] text-warning">
          {staleValues.join(", ")} {staleValues.length === 1 ? "is" : "are"} not in the current options for this property.
        </span>
      )}
      {problem && (
        <span role="alert" className="text-[10px] text-danger">
          {problem}
        </span>
      )}
    </div>
  );
}
