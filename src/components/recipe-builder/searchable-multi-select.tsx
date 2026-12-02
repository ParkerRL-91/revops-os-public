"use client";

import { useState } from "react";
import { Search, X } from "lucide-react";

export interface MultiSelectOption {
  value: string;
  label: string;
  group: string;
}

interface Props {
  options: MultiSelectOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
}

export function SearchableMultiSelect({ options, selected, onChange, placeholder = "Search properties..." }: Props) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const matches = options.filter(
    (o) => !selected.includes(o.value) && (q === "" || `${o.group} ${o.label}`.toLowerCase().includes(q))
  );
  const labelOf = (value: string) => {
    const o = options.find((x) => x.value === value);
    return o ? `${o.group}.${o.label}` : value;
  };

  return (
    <div className="space-y-2">
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {selected.map((value) => (
            <span
              key={value}
              className="inline-flex items-center gap-1 rounded-lg border border-accent bg-accent-light px-2.5 py-1 text-xs text-accent"
            >
              {labelOf(value)}
              <button
                type="button"
                aria-label={`Remove ${labelOf(value)} from Group By`}
                onClick={() => onChange(selected.filter((s) => s !== value))}
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-foreground-muted" />
        <input
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls="group-by-options"
          aria-label="Search Group By properties"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={placeholder}
          className="w-full rounded-lg border border-border py-1.5 pl-8 pr-2 text-xs"
        />
      </div>
      <ul
        id="group-by-options"
        role="listbox"
        aria-multiselectable="true"
        className="max-h-48 overflow-auto rounded-lg border border-border divide-y divide-border"
      >
        {matches.length === 0 ? (
          <li className="px-3 py-2 text-xs text-foreground-muted">No properties match your search.</li>
        ) : (
          matches.map((o) => (
            <li key={o.value} role="option" aria-selected="false">
              <button
                type="button"
                onClick={() => onChange([...selected, o.value])}
                className="w-full px-3 py-1.5 text-left text-xs text-foreground-secondary hover:bg-surface-hover"
              >
                <span className="text-foreground-muted">{o.group}.</span>
                {o.label}
              </button>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}
