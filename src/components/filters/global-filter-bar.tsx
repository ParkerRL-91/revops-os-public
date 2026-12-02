"use client";

import { useState, useRef, useEffect } from "react";
import { CalendarDays, ChevronDown, Filter, X, Check, Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useFilterStore, type DateRange } from "@/lib/stores/filters";
import { FilterSetSelector, useFilterSetFromUrl, getShareableFilterUrl } from "./filter-set-selector";
import { SaveFilterSetDialog, filtersToSpec } from "./save-filter-set-dialog";
import type { SavedFilterSet } from "./filter-set-selector";
import { toast } from "sonner";

const DATE_RANGE_OPTIONS: { value: DateRange; label: string }[] = [
  { value: "this_month", label: "This Month" },
  { value: "this_quarter", label: "This Quarter" },
  { value: "this_year", label: "This Year" },
  { value: "last_month", label: "Last Month" },
  { value: "last_quarter", label: "Last Quarter" },
  { value: "last_year", label: "Last Year" },
  { value: "last_30_days", label: "Last 30 Days" },
  { value: "last_90_days", label: "Last 90 Days" },
];

interface PipelineOption {
  id: string;
  label: string;
}

function Dropdown({
  trigger,
  children,
}: {
  trigger: React.ReactNode;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    if (open) document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <div onClick={() => setOpen(!open)}>{trigger}</div>
      {open && (
        <div className="absolute left-0 top-full z-40 mt-1 min-w-[220px] rounded-lg border border-border bg-surface py-1 shadow-lg max-h-64 overflow-y-auto">
          {children}
        </div>
      )}
    </div>
  );
}

export function GlobalFilterBar() {
  const { filters, setDateRange, setPipelines, clearFilters } = useFilterStore();
  const [pipelines, setPipelineOptions] = useState<PipelineOption[]>([]);

  // Filter set state
  const [activeFilterSetId, setActiveFilterSetId] = useState<string | null>(null);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [editingFilterSet, setEditingFilterSet] = useState<SavedFilterSet | null>(null);
  const [, setRefreshKey] = useState(0);

  // Load filter set from URL on mount
  useFilterSetFromUrl(setActiveFilterSetId);

  // Load pipeline metadata for the dropdown
  useEffect(() => {
    fetch("/api/pipelines")
      .then((r) => r.json())
      .then((data) => {
        setPipelineOptions(
          (data.pipelines ?? []).map((p: { id: string; label: string }) => ({
            id: p.id,
            label: p.label,
          }))
        );
      })
      .catch(() => {});
  }, []);

  const dateLabel =
    DATE_RANGE_OPTIONS.find((o) => o.value === filters.dateRange)?.label ??
    "Custom Range";

  const selectedPipelineLabel =
    filters.pipelineIds.length === 0
      ? "All Pipelines"
      : filters.pipelineIds.length === 1
      ? pipelines.find((p) => p.id === filters.pipelineIds[0])?.label ?? "1 Pipeline"
      : `${filters.pipelineIds.length} Pipelines`;

  const hasActiveFilters =
    filters.dateRange !== "this_quarter" ||
    filters.pipelineIds.length > 0 ||
    filters.ownerIds.length > 0;

  const togglePipeline = (id: string) => {
    if (filters.pipelineIds.includes(id)) {
      setPipelines(filters.pipelineIds.filter((p) => p !== id));
    } else {
      setPipelines([...filters.pipelineIds, id]);
    }
    // When user manually changes filters, deactivate the active filter set
    setActiveFilterSetId(null);
  };

  const handleDateChange = (range: DateRange) => {
    setDateRange(range);
    setActiveFilterSetId(null);
  };

  const handleClear = () => {
    clearFilters();
    setActiveFilterSetId(null);
    const url = new URL(window.location.href);
    url.searchParams.delete("filterSet");
    url.searchParams.delete("filters");
    window.history.replaceState({}, "", url.toString());
  };

  const handleCopyShareLink = () => {
    const specs = filtersToSpec(filters);
    const url = getShareableFilterUrl(specs);
    navigator.clipboard.writeText(url).then(
      () => toast.success("Shareable filter link copied to clipboard"),
      () => toast.error("Failed to copy link")
    );
  };

  const handleEdit = (fs: SavedFilterSet) => {
    setEditingFilterSet(fs);
    setSaveDialogOpen(true);
  };

  const handleSaveNew = () => {
    setEditingFilterSet(null);
    setSaveDialogOpen(true);
  };

  return (
    <>
      <div className="flex items-center gap-3 rounded-lg border border-border bg-surface px-4 py-2.5 -mt-2 mb-2">
        <div className="flex items-center gap-2 text-sm text-foreground-secondary">
          <Filter className="h-3.5 w-3.5" />
          <span className="text-xs font-medium">
            Filters
          </span>
        </div>

        <div className="h-4 w-px bg-skeleton" />

        {/* Date Range */}
        <Dropdown
          trigger={
            <Button variant="outline" size="sm" className="gap-1.5 text-xs">
              <CalendarDays className="h-3.5 w-3.5" />
              {dateLabel}
              <ChevronDown className="h-3 w-3" />
            </Button>
          }
        >
          {DATE_RANGE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              onClick={() => handleDateChange(opt.value)}
              className={`block w-full px-3 py-1.5 text-left text-sm transition-colors ${
                filters.dateRange === opt.value
                  ? "bg-accent-light text-accent font-medium"
                  : "text-foreground-secondary hover:bg-surface-hover"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </Dropdown>

        {/* Pipeline filter */}
        <Dropdown
          trigger={
            <Button
              variant="outline"
              size="sm"
              className={`gap-1.5 text-xs ${
                filters.pipelineIds.length > 0 ? "border-accent bg-accent-light text-accent" : ""
              }`}
            >
              {selectedPipelineLabel}
              <ChevronDown className="h-3 w-3" />
            </Button>
          }
        >
          {pipelines.length === 0 ? (
            <div className="px-3 py-2 text-xs text-foreground-muted">
              No pipelines synced yet. Run a sync first.
            </div>
          ) : (
            <>
              <button
                onClick={() => {
                  setPipelines([]);
                  setActiveFilterSetId(null);
                }}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm transition-colors ${
                  filters.pipelineIds.length === 0
                    ? "bg-accent-light text-accent font-medium"
                    : "text-foreground-secondary hover:bg-surface-hover"
                }`}
              >
                All Pipelines
              </button>
              {pipelines.map((p) => {
                const selected = filters.pipelineIds.includes(p.id);
                return (
                  <button
                    key={p.id}
                    onClick={() => togglePipeline(p.id)}
                    className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-sm transition-colors ${
                      selected
                        ? "bg-accent-light text-accent font-medium"
                        : "text-foreground-secondary hover:bg-surface-hover"
                    }`}
                  >
                    {p.label}
                    {selected && <Check className="h-3.5 w-3.5" />}
                  </button>
                );
              })}
            </>
          )}
        </Dropdown>

        <div className="h-4 w-px bg-skeleton" />

        {/* Saved Filter Sets */}
        <FilterSetSelector
          onSaveNew={handleSaveNew}
          onEdit={handleEdit}
          activeFilterSetId={activeFilterSetId}
          onActiveFilterSetChange={setActiveFilterSetId}
        />

        {/* Share link button */}
        {hasActiveFilters && (
          <Button
            variant="ghost"
            size="sm"
            className="gap-1 text-xs text-foreground-secondary"
            onClick={handleCopyShareLink}
            title="Copy shareable link with current filters"
          >
            <Link2 className="h-3 w-3" />
          </Button>
        )}

        {/* Clear */}
        {hasActiveFilters && (
          <div className="ml-auto">
            <Button
              variant="ghost"
              size="sm"
              className="gap-1 text-xs text-foreground-secondary"
              onClick={handleClear}
            >
              <X className="h-3 w-3" />
              Clear
            </Button>
          </div>
        )}
      </div>

      {/* Save / Edit dialog */}
      <SaveFilterSetDialog
        open={saveDialogOpen}
        onClose={() => {
          setSaveDialogOpen(false);
          setEditingFilterSet(null);
        }}
        currentFilters={filters}
        editingId={editingFilterSet?.id}
        editingName={editingFilterSet?.name}
        editingScope={editingFilterSet?.scope}
        editingIsShared={editingFilterSet?.isShared}
        onSaved={() => setRefreshKey((k) => k + 1)}
      />
    </>
  );
}
