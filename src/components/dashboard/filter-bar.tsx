"use client";

import React, { useState, useEffect, useRef } from "react";
import { Plus, X, ChevronDown, Filter } from "lucide-react";
import { resolveFieldLabel } from "@/lib/field-labels";

// ─── Types ─────────────────────────────────────────────────────────────────

export interface DashboardFilter {
  id: string;
  name: string;
  type: "date_range" | "category" | "number_range";
  field: string;       // CRM property name, e.g. "dealstage", "closedate"
  objectType: string;  // "deals", "contacts", etc.
}

export type DateRangeValue = { from: string; to: string }; // ISO date strings
export type CategoryValue = string[];
export type NumberRangeValue = { min?: number; max?: number };
export type FilterValue = DateRangeValue | CategoryValue | NumberRangeValue | null;

export type ActiveFilterValues = Record<string, FilterValue>;

/** Minimal widget shape needed for field-usage analysis in the filter bar. */
export interface FilterBarWidget {
  id: string;
  objectType?: string;
  groupBy?: string;
  aggregation?: string;
  dataSource?: "builtin" | "dataset";
  xField?: string;
  yField?: string;
  groupByField?: string;
}

interface FilterBarProps {
  filters: DashboardFilter[];
  activeValues: ActiveFilterValues;
  onValueChange: (filterId: string, value: FilterValue) => void;
  onClearAll: () => void;
  editMode: boolean;
  onAddFilter: (def: Omit<DashboardFilter, "id">) => void;
  onRemoveFilter: (filterId: string) => void;
  fiscalYearStartMonth?: number;
  /** Widgets on the dashboard — used to compute shared field usage for smart filter creation. */
  widgets?: FilterBarWidget[];
}

// ─── Date presets ───────────────────────────────────────────────────────────

import { DATE_PRESETS as SHARED_DATE_PRESETS } from "@/lib/date-presets";

// Use the shared date presets from date-presets.ts — includes fiscal presets.
// Fiscal year start month is passed via the FilterBar's fiscalYearStartMonth prop.
function buildDatePresets(fiscalStart: number) {
  return SHARED_DATE_PRESETS.map((p) => ({
    label: p.label,
    range: () => p.range(fiscalStart),
  }));
}

// ─── Value display helpers ──────────────────────────────────────────────────

function formatFilterValue(filter: DashboardFilter, value: FilterValue): string {
  if (!value) return "";
  if (filter.type === "date_range") {
    const v = value as DateRangeValue;
    return `${v.from} – ${v.to}`;
  }
  if (filter.type === "category") {
    const v = value as CategoryValue;
    if (v.length === 0) return "";
    if (v.length === 1) return v[0];
    return `${v[0]} +${v.length - 1}`;
  }
  if (filter.type === "number_range") {
    const v = value as NumberRangeValue;
    if (v.min != null && v.max != null) return `${v.min} – ${v.max}`;
    if (v.min != null) return `≥ ${v.min}`;
    if (v.max != null) return `≤ ${v.max}`;
  }
  return "";
}

function hasValue(value: FilterValue): boolean {
  if (!value) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") {
    if ("from" in value) return !!(value as DateRangeValue).from;
    if ("min" in value || "max" in value) {
      const v = value as NumberRangeValue;
      return v.min != null || v.max != null;
    }
  }
  return false;
}

// ─── Input Popovers ─────────────────────────────────────────────────────────

function DateRangePopover({
  value,
  onChange,
  onClose,
  datePresets,
}: {
  value: FilterValue;
  onChange: (v: DateRangeValue) => void;
  onClose: () => void;
  datePresets: { label: string; range: () => DateRangeValue }[];
}) {
  const current = (value as DateRangeValue) || { from: "", to: "" };
  const [from, setFrom] = useState(current.from);
  const [to, setTo] = useState(current.to);

  return (
    <div className="w-72 p-3 space-y-3">
      <div className="grid grid-cols-2 gap-2">
        {datePresets.map((p) => (
          <button
            key={p.label}
            onClick={() => { const r = p.range(); onChange(r); onClose(); }}
            className="text-left rounded-lg px-2.5 py-1.5 text-xs text-foreground-secondary
              hover:bg-background-hover hover:text-foreground transition-colors"
          >
            {p.label}
          </button>
        ))}
      </div>
      <div className="border-t border-border pt-2 space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] text-foreground-muted mb-1">From</label>
            <input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="w-full rounded border border-border bg-background-secondary px-2 py-1 text-xs text-foreground focus:border-accent outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] text-foreground-muted mb-1">To</label>
            <input
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="w-full rounded border border-border bg-background-secondary px-2 py-1 text-xs text-foreground focus:border-accent outline-none"
            />
          </div>
        </div>
        <button
          onClick={() => { if (from || to) { onChange({ from, to }); onClose(); } }}
          disabled={!from && !to}
          className="w-full rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white
            hover:bg-accent/90 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          Apply
        </button>
      </div>
    </div>
  );
}

function CategoryPopover({
  filter,
  value,
  onChange,
  onClose,
}: {
  filter: DashboardFilter;
  value: FilterValue;
  onChange: (v: CategoryValue) => void;
  onClose: () => void;
}) {
  const [options, setOptions] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const selected = (value as CategoryValue) || [];

  useEffect(() => {
    fetch(`/api/crm/query?objectType=${filter.objectType}&groupBy=${filter.field}&aggregation=count&limit=100`)
      .then((r) => r.json())
      .then((d) => {
        const vals = (d.data || []).map((row: Record<string, unknown>) => String(row.group || "")).filter(Boolean);
        setOptions(vals);
      })
      .catch(() => {});
  }, [filter.objectType, filter.field]);

  const filtered = options.filter((o) => o.toLowerCase().includes(search.toLowerCase()));

  function toggle(opt: string) {
    if (selected.includes(opt)) {
      onChange(selected.filter((s) => s !== opt));
    } else {
      onChange([...selected, opt]);
    }
  }

  return (
    <div className="w-56 p-2 space-y-1.5">
      <input
        type="text"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search…"
        className="w-full rounded border border-border bg-background-secondary px-2.5 py-1.5 text-xs text-foreground focus:border-accent outline-none"
      />
      <div className="max-h-48 overflow-y-auto space-y-0.5">
        {filtered.length === 0 && (
          <p className="text-xs text-foreground-muted text-center py-3">No options</p>
        )}
        {filtered.map((opt) => (
          <label key={opt} className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-background-hover cursor-pointer">
            <input
              type="checkbox"
              checked={selected.includes(opt)}
              onChange={() => toggle(opt)}
              className="accent-accent"
            />
            <span className="text-xs text-foreground truncate">{opt}</span>
          </label>
        ))}
      </div>
      {selected.length > 0 && (
        <div className="border-t border-border pt-1.5 flex justify-between items-center">
          <span className="text-[11px] text-foreground-muted">{selected.length} selected</span>
          <button
            onClick={() => { onChange(selected); onClose(); }}
            className="text-xs font-medium text-accent hover:text-accent/80"
          >
            Apply
          </button>
        </div>
      )}
    </div>
  );
}

function NumberRangePopover({
  value,
  onChange,
  onClose,
}: {
  value: FilterValue;
  onChange: (v: NumberRangeValue) => void;
  onClose: () => void;
}) {
  const current = (value as NumberRangeValue) || {};
  const [min, setMin] = useState(current.min != null ? String(current.min) : "");
  const [max, setMax] = useState(current.max != null ? String(current.max) : "");

  return (
    <div className="w-52 p-3 space-y-3">
      <div className="flex items-center gap-2">
        <input
          type="number"
          value={min}
          onChange={(e) => setMin(e.target.value)}
          placeholder="Min"
          className="flex-1 rounded border border-border bg-background-secondary px-2 py-1.5 text-xs text-foreground focus:border-accent outline-none"
        />
        <span className="text-xs text-foreground-muted">–</span>
        <input
          type="number"
          value={max}
          onChange={(e) => setMax(e.target.value)}
          placeholder="Max"
          className="flex-1 rounded border border-border bg-background-secondary px-2 py-1.5 text-xs text-foreground focus:border-accent outline-none"
        />
      </div>
      <button
        onClick={() => {
          const v: NumberRangeValue = {};
          if (min !== "") v.min = Number(min);
          if (max !== "") v.max = Number(max);
          onChange(v);
          onClose();
        }}
        disabled={min === "" && max === ""}
        className="w-full rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white
          hover:bg-accent/90 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
      >
        Apply
      </button>
    </div>
  );
}

// ─── Filter popover wrapper ─────────────────────────────────────────────────

function FilterPopover({
  filter,
  value,
  onChange,
  onClose,
  datePresets,
}: {
  filter: DashboardFilter;
  value: FilterValue;
  onChange: (v: FilterValue) => void;
  onClose: () => void;
  datePresets: { label: string; range: () => DateRangeValue }[];
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [onClose]);

  return (
    <div
      ref={ref}
      className="absolute top-full left-0 mt-1 z-50 rounded-xl border border-border bg-surface shadow-lg"
    >
      {filter.type === "date_range" && (
        <DateRangePopover
          value={value}
          onChange={onChange as (v: DateRangeValue) => void}
          onClose={onClose}
          datePresets={datePresets}
        />
      )}
      {filter.type === "category" && (
        <CategoryPopover
          filter={filter}
          value={value}
          onChange={onChange as (v: CategoryValue) => void}
          onClose={onClose}
        />
      )}
      {filter.type === "number_range" && (
        <NumberRangePopover
          value={value}
          onChange={onChange as (v: NumberRangeValue) => void}
          onClose={onClose}
        />
      )}
    </div>
  );
}

// ─── Individual filter pill ─────────────────────────────────────────────────

function FilterPill({
  filter,
  value,
  onChange,
  editMode,
  onRemove,
  datePresets,
}: {
  filter: DashboardFilter;
  value: FilterValue;
  onChange: (v: FilterValue) => void;
  editMode: boolean;
  onRemove: () => void;
  datePresets: { label: string; range: () => DateRangeValue }[];
}) {
  const [open, setOpen] = useState(false);
  const active = hasValue(value);
  const displayValue = active ? formatFilterValue(filter, value) : null;

  return (
    <div className="relative">
      <button
        onClick={() => setOpen(!open)}
        className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors
          ${active
            ? "border-accent bg-accent/10 text-accent"
            : "border-border bg-background-secondary text-foreground-secondary hover:border-accent/50"
          }`}
      >
        <span>{filter.name}</span>
        {displayValue && (
          <span className="opacity-75 max-w-[120px] truncate">: {displayValue}</span>
        )}
        <ChevronDown className="h-3 w-3 shrink-0" />
        {active && (
          <span
            role="button"
            onClick={(e) => { e.stopPropagation(); onChange(null); }}
            className="ml-0.5 hover:text-destructive transition-colors"
          >
            <X className="h-3 w-3" />
          </span>
        )}
      </button>

      {open && (
        <FilterPopover
          filter={filter}
          value={value}
          onChange={(v) => { onChange(v); setOpen(false); }}
          onClose={() => setOpen(false)}
          datePresets={datePresets}
        />
      )}

      {editMode && (
        <button
          onClick={onRemove}
          title="Remove filter"
          className="absolute -top-1.5 -right-1.5 h-4 w-4 rounded-full bg-destructive text-white
            flex items-center justify-center hover:bg-destructive/80 transition-colors z-10"
        >
          <X className="h-2.5 w-2.5" />
        </button>
      )}
    </div>
  );
}

// ─── Add Filter popover ─────────────────────────────────────────────────────

interface AddFilterPopoverProps {
  onAdd: (filter: Omit<DashboardFilter, "id">) => void;
  onClose: () => void;
  widgets?: FilterBarWidget[];
}

/** All available CRM filter fields across object types. */
const ALL_CRM_FILTER_FIELDS: { field: string; objectType: string; type: "date_range" | "category" | "number_range" }[] = [
  // Deals
  { field: "closedate", objectType: "deals", type: "date_range" },
  { field: "createdate", objectType: "deals", type: "date_range" },
  { field: "dealstage", objectType: "deals", type: "category" },
  { field: "pipeline", objectType: "deals", type: "category" },
  { field: "hubspot_owner_id", objectType: "deals", type: "category" },
  { field: "hs_forecast_category", objectType: "deals", type: "category" },
  { field: "amount", objectType: "deals", type: "number_range" },
  { field: "hs_arr", objectType: "deals", type: "number_range" },
  { field: "hs_mrr", objectType: "deals", type: "number_range" },
  // Contacts
  { field: "hs_lead_status", objectType: "contacts", type: "category" },
  { field: "lifecyclestage", objectType: "contacts", type: "category" },
  { field: "country", objectType: "contacts", type: "category" },
  // Companies
  { field: "industry", objectType: "companies", type: "category" },
  { field: "annualrevenue", objectType: "companies", type: "number_range" },
  // Tickets
  { field: "hs_pipeline_stage", objectType: "tickets", type: "category" },
  { field: "hs_ticket_priority", objectType: "tickets", type: "category" },
];

/** Auto-detect filter type from a field name. */
function detectFilterType(field: string): "date_range" | "category" | "number_range" {
  const dateSuffixes = ["date", "createdate", "closedate", "hs_closed_won_date", "hs_lastmodifieddate", "notes_last_updated"];
  if (dateSuffixes.some((s) => field.toLowerCase().includes(s.toLowerCase()))) return "date_range";
  const numericFields = ["amount", "hs_arr", "hs_mrr", "annualrevenue", "numberofemployees", "num_"];
  if (numericFields.some((s) => field.toLowerCase().includes(s.toLowerCase()))) return "number_range";
  return "category";
}

/** Cross-object fields that exist on all CRM objects. */
const CROSS_OBJECT_FIELDS_SET = new Set([
  "hubspot_owner_id", "createdate", "hs_lastmodifieddate", "notes_last_updated",
]);

/** Known fields per object type — for computing which widgets a field applies to. */
const OBJECT_TYPE_KNOWN_FIELDS: Record<string, Set<string>> = {
  deals: new Set([
    "dealstage", "pipeline", "hubspot_owner_id", "hs_forecast_category",
    "deal_currency_code", "hs_deal_type", "closedate", "createdate",
    "amount", "hs_arr", "hs_mrr", "hs_closed_won_date",
    "hs_lastmodifieddate", "notes_last_updated",
  ]),
  contacts: new Set([
    "hubspot_owner_id", "hs_lead_status", "lifecyclestage", "country",
    "industry", "createdate", "hs_lastmodifieddate", "notes_last_updated",
  ]),
  companies: new Set([
    "hubspot_owner_id", "industry", "lifecyclestage", "country",
    "annualrevenue", "createdate", "hs_lastmodifieddate", "notes_last_updated",
  ]),
  tickets: new Set([
    "hs_pipeline_stage", "hubspot_owner_id", "hs_ticket_priority",
    "createdate", "hs_lastmodifieddate", "notes_last_updated",
  ]),
};

/** Count how many widgets a given field would auto-apply to. */
function countMatchingWidgets(
  field: string,
  fieldObjectType: string,
  widgets: FilterBarWidget[],
): number {
  let count = 0;
  for (const w of widgets) {
    // Cross-object fields match everything
    if (CROSS_OBJECT_FIELDS_SET.has(field)) { count++; continue; }
    // Builtin widgets
    if (w.dataSource !== "dataset" && w.objectType) {
      const known = OBJECT_TYPE_KNOWN_FIELDS[w.objectType];
      if (known?.has(field) || w.objectType === fieldObjectType) { count++; continue; }
    }
    // Dataset widgets
    if (w.dataSource === "dataset") {
      if (w.xField === field || w.yField === field || w.groupByField === field) { count++; continue; }
    }
  }
  return count;
}

function AddFilterPopover({ onAdd, onClose, widgets = [] }: AddFilterPopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [onClose]);

  // Deduplicate fields (cross-object fields show once, not per object type)
  const seenFields = new Set<string>();
  const uniqueFields: { field: string; objectType: string; type: "date_range" | "category" | "number_range"; label: string; widgetCount: number }[] = [];
  for (const f of ALL_CRM_FILTER_FIELDS) {
    if (seenFields.has(f.field)) continue;
    seenFields.add(f.field);
    uniqueFields.push({
      ...f,
      label: resolveFieldLabel(f.field),
      widgetCount: widgets.length > 0 ? countMatchingWidgets(f.field, f.objectType, widgets) : 0,
    });
  }

  // Split into shared (2+ widgets) and other
  const shared = uniqueFields.filter((f) => f.widgetCount >= 2);
  const other = uniqueFields.filter((f) => f.widgetCount < 2);

  // Apply search filter
  const matchesSearch = (f: { field: string; label: string }) =>
    !search || f.label.toLowerCase().includes(search.toLowerCase()) || f.field.toLowerCase().includes(search.toLowerCase());

  const filteredShared = shared.filter(matchesSearch);
  const filteredOther = other.filter(matchesSearch);

  function handleSelect(f: typeof uniqueFields[number]) {
    onAdd({
      name: f.label,
      field: f.field,
      type: f.type,
      objectType: f.objectType,
    });
    onClose();
  }

  return (
    <div
      ref={ref}
      className="absolute top-full left-0 mt-1 z-50 w-80 rounded-xl border border-border bg-surface shadow-lg p-3 space-y-2"
    >
      <p className="text-xs font-semibold text-foreground">Add a global filter</p>
      <input
        type="text"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search fields..."
        autoFocus
        className="w-full rounded-lg border border-border bg-background-secondary px-3 py-1.5 text-xs text-foreground focus:border-accent outline-none"
      />
      <div className="max-h-64 overflow-y-auto space-y-1">
        {filteredShared.length > 0 && (
          <>
            <p className="text-[10px] font-semibold text-foreground-muted uppercase tracking-wide px-1 pt-1">
              Shared fields
            </p>
            {filteredShared.map((f) => (
              <button
                key={f.field}
                onClick={() => handleSelect(f)}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left
                  hover:bg-background-hover transition-colors group"
              >
                <span className="text-xs text-foreground flex-1">{f.label}</span>
                <span className="text-[10px] text-accent bg-accent/10 rounded-full px-1.5 py-0.5">
                  {f.widgetCount} widgets
                </span>
                <span className="text-[10px] text-foreground-muted capitalize">{f.type.replace("_", " ")}</span>
              </button>
            ))}
          </>
        )}
        {filteredOther.length > 0 && (
          <>
            <p className="text-[10px] font-semibold text-foreground-muted uppercase tracking-wide px-1 pt-1">
              {filteredShared.length > 0 ? "Other fields" : "All fields"}
            </p>
            {filteredOther.map((f) => (
              <button
                key={f.field}
                onClick={() => handleSelect(f)}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left
                  hover:bg-background-hover transition-colors"
              >
                <span className="text-xs text-foreground flex-1">{f.label}</span>
                {f.widgetCount > 0 && (
                  <span className="text-[10px] text-foreground-muted">{f.widgetCount} widget{f.widgetCount !== 1 ? "s" : ""}</span>
                )}
                <span className="text-[10px] text-foreground-muted capitalize">{f.type.replace("_", " ")}</span>
              </button>
            ))}
          </>
        )}
        {filteredShared.length === 0 && filteredOther.length === 0 && (
          <p className="text-xs text-foreground-muted text-center py-3">No matching fields</p>
        )}
      </div>
    </div>
  );
}

// ─── Main Filter Bar ────────────────────────────────────────────────────────

export function FilterBar({
  filters,
  activeValues,
  onValueChange,
  onClearAll,
  editMode,
  onAddFilter,
  onRemoveFilter,
  fiscalYearStartMonth = 1,
  widgets,
}: FilterBarProps) {
  const [showAddPopover, setShowAddPopover] = useState(false);
  const addRef = useRef<HTMLDivElement>(null);
  const safeFiscalMonth = (fiscalYearStartMonth >= 1 && fiscalYearStartMonth <= 12) ? fiscalYearStartMonth : 1;
  const datePresets = React.useMemo(() => buildDatePresets(safeFiscalMonth), [safeFiscalMonth]);

  const anyActive = filters.some((f) => hasValue(activeValues[f.id]));

  if (filters.length === 0 && !editMode) return null;

  return (
    <div className="flex items-center gap-2 px-4 py-2 border-b border-border bg-surface flex-wrap relative">
      <Filter className="h-3.5 w-3.5 text-foreground-muted shrink-0" />

      {filters.map((filter) => (
        <FilterPill
          key={filter.id}
          filter={filter}
          value={activeValues[filter.id] ?? null}
          onChange={(v) => onValueChange(filter.id, v)}
          editMode={editMode}
          onRemove={() => onRemoveFilter(filter.id)}
          datePresets={datePresets}
        />
      ))}

      {editMode && (
        <div ref={addRef} className="relative">
          <button
            onClick={() => setShowAddPopover(!showAddPopover)}
            className="flex items-center gap-1.5 rounded-full border border-dashed border-border
              px-2.5 py-1 text-xs text-foreground-muted hover:border-accent hover:text-accent
              transition-colors"
          >
            <Plus className="h-3 w-3" />
            Add filter
          </button>
          {showAddPopover && (
            <AddFilterPopover
              onAdd={(def) => {
                onAddFilter(def);
                setShowAddPopover(false);
              }}
              onClose={() => setShowAddPopover(false)}
              widgets={widgets}
            />
          )}
        </div>
      )}

      {anyActive && (
        <button
          onClick={onClearAll}
          className="ml-auto text-xs text-foreground-muted hover:text-foreground-secondary underline underline-offset-2"
        >
          Clear all
        </button>
      )}
    </div>
  );
}
