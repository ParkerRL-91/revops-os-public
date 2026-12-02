"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { Bookmark, ChevronDown, Users, User, Trash2, Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useFilterStore, type GlobalFilters } from "@/lib/stores/filters";
import { toast } from "sonner";

export interface SavedFilterSet {
  id: string;
  name: string;
  filters: FilterSpec[];
  scope: string;
  isShared: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

interface FilterSpec {
  field: string;
  op: string;
  value: string | string[] | null;
}

function applyFilterSet(
  specs: FilterSpec[],
  store: ReturnType<typeof useFilterStore.getState>
) {
  // Reset to defaults first
  store.clearFilters();

  for (const spec of specs) {
    switch (spec.field) {
      case "dateRange":
        if (typeof spec.value === "string") {
          store.setDateRange(spec.value as GlobalFilters["dateRange"]);
        }
        break;
      case "customStartDate":
        // Will be handled together with customEndDate
        break;
      case "customEndDate": {
        const startSpec = specs.find((s) => s.field === "customStartDate");
        if (startSpec && typeof startSpec.value === "string" && typeof spec.value === "string") {
          store.setCustomDates(startSpec.value, spec.value);
        }
        break;
      }
      case "pipelineIds":
        if (Array.isArray(spec.value)) {
          store.setPipelines(spec.value);
        }
        break;
      case "ownerIds":
        if (Array.isArray(spec.value)) {
          store.setOwners(spec.value);
        }
        break;
      case "dealStages":
        if (Array.isArray(spec.value)) {
          store.setDealStages(spec.value);
        }
        break;
    }
  }
}

interface FilterSetSelectorProps {
  onSaveNew: () => void;
  onEdit: (filterSet: SavedFilterSet) => void;
  activeFilterSetId: string | null;
  onActiveFilterSetChange: (id: string | null) => void;
}

export function FilterSetSelector({
  onSaveNew,
  onEdit,
  activeFilterSetId,
  onActiveFilterSetChange,
}: FilterSetSelectorProps) {
  const [open, setOpen] = useState(false);
  const [filterSets, setFilterSets] = useState<SavedFilterSet[]>([]);
  const [loading, setLoading] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const store = useFilterStore();

  const fetchFilterSets = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/filter-sets");
      if (res.ok) {
        const data = await res.json();
        setFilterSets(data.filterSets ?? []);
      }
    } catch {
      // Silently fail
    } finally {
      setLoading(false);
    }
  }, []);

  // Load on mount
  useEffect(() => {
    fetchFilterSets();
  }, [fetchFilterSets]);

  // Close on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    if (open) document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [open]);

  const handleApply = (fs: SavedFilterSet) => {
    applyFilterSet(fs.filters, store);
    onActiveFilterSetChange(fs.id);
    setOpen(false);
    toast.success(`Applied "${fs.name}"`);

    // Encode in URL
    const url = new URL(window.location.href);
    url.searchParams.set("filterSet", fs.id);
    window.history.replaceState({}, "", url.toString());
  };

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const res = await fetch(`/api/filter-sets?id=${id}`, { method: "DELETE" });
      if (res.ok) {
        setFilterSets((prev) => prev.filter((fs) => fs.id !== id));
        if (activeFilterSetId === id) {
          onActiveFilterSetChange(null);
        }
        toast.success("Filter set deleted");
      }
    } catch {
      toast.error("Failed to delete filter set");
    }
  };

  const handleClearActive = () => {
    store.clearFilters();
    onActiveFilterSetChange(null);
    setOpen(false);

    const url = new URL(window.location.href);
    url.searchParams.delete("filterSet");
    window.history.replaceState({}, "", url.toString());
  };

  const activeSet = filterSets.find((fs) => fs.id === activeFilterSetId);
  const personalSets = filterSets.filter((fs) => !fs.isShared);
  const sharedSets = filterSets.filter((fs) => fs.isShared);

  return (
    <div className="relative" ref={ref}>
      {/* Trigger */}
      <Button
        variant="outline"
        size="sm"
        className={`gap-1.5 text-xs ${activeSet ? "border-accent bg-accent-light text-accent" : ""}`}
        onClick={() => {
          if (!open) fetchFilterSets(); // Refresh when opening
          setOpen(!open);
        }}
      >
        <Bookmark className="h-3.5 w-3.5" />
        {activeSet ? activeSet.name : "Saved Sets"}
        <ChevronDown className="h-3 w-3" />
      </Button>

      {/* Dropdown */}
      {open && (
        <div className="absolute left-0 top-full z-40 mt-1 w-72 rounded-lg border border-border bg-surface py-1 shadow-lg">
          {loading && filterSets.length === 0 ? (
            <div className="px-3 py-2 text-xs text-foreground-muted">Loading...</div>
          ) : filterSets.length === 0 ? (
            <div className="px-3 py-2 text-xs text-foreground-muted">
              No saved filter sets yet
            </div>
          ) : (
            <>
              {/* Active set clear */}
              {activeSet && (
                <button
                  onClick={handleClearActive}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-foreground-secondary hover:bg-surface-hover"
                >
                  Clear active set
                </button>
              )}

              {/* Personal sets */}
              {personalSets.length > 0 && (
                <>
                  <div className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-foreground-muted">
                    <User className="h-3 w-3" />
                    My Sets
                  </div>
                  {personalSets.map((fs) => (
                    <FilterSetItem
                      key={fs.id}
                      filterSet={fs}
                      isActive={fs.id === activeFilterSetId}
                      onApply={() => handleApply(fs)}
                      onEdit={(e) => {
                        e.stopPropagation();
                        setOpen(false);
                        onEdit(fs);
                      }}
                      onDelete={(e) => handleDelete(fs.id, e)}
                    />
                  ))}
                </>
              )}

              {/* Shared sets */}
              {sharedSets.length > 0 && (
                <>
                  <div className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-foreground-muted">
                    <Users className="h-3 w-3" />
                    Team Sets
                  </div>
                  {sharedSets.map((fs) => (
                    <FilterSetItem
                      key={fs.id}
                      filterSet={fs}
                      isActive={fs.id === activeFilterSetId}
                      onApply={() => handleApply(fs)}
                      onEdit={(e) => {
                        e.stopPropagation();
                        setOpen(false);
                        onEdit(fs);
                      }}
                      onDelete={(e) => handleDelete(fs.id, e)}
                    />
                  ))}
                </>
              )}
            </>
          )}

          {/* Divider + Save new */}
          <div className="my-1 border-t border-border" />
          <button
            onClick={() => {
              setOpen(false);
              onSaveNew();
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-accent hover:bg-surface-hover"
          >
            <Plus className="h-3.5 w-3.5" />
            Save current as...
          </button>
        </div>
      )}
    </div>
  );
}

// Individual filter set item in the dropdown
function FilterSetItem({
  filterSet,
  isActive,
  onApply,
  onEdit,
  onDelete,
}: {
  filterSet: SavedFilterSet;
  isActive: boolean;
  onApply: () => void;
  onEdit: (e: React.MouseEvent) => void;
  onDelete: (e: React.MouseEvent) => void;
}) {
  return (
    <button
      onClick={onApply}
      className={`group flex w-full items-center justify-between px-3 py-1.5 text-left text-sm transition-colors ${
        isActive
          ? "bg-accent-light text-accent font-medium"
          : "text-foreground hover:bg-surface-hover"
      }`}
    >
      <span className="truncate">{filterSet.name}</span>
      <span className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
        <span
          onClick={onEdit}
          className="rounded p-0.5 hover:bg-surface-hover"
          title="Edit"
        >
          <Pencil className="h-3 w-3" />
        </span>
        <span
          onClick={onDelete}
          className="rounded p-0.5 text-red-500 hover:bg-red-50"
          title="Delete"
        >
          <Trash2 className="h-3 w-3" />
        </span>
      </span>
    </button>
  );
}

/**
 * Hook: load a filter set from URL on page load
 */
export function useFilterSetFromUrl(
  onActiveFilterSetChange: (id: string | null) => void
) {
  const store = useFilterStore();

  useEffect(() => {
    const url = new URL(window.location.href);
    const filterSetId = url.searchParams.get("filterSet");
    const filtersParam = url.searchParams.get("filters");

    if (filterSetId) {
      // Load by ID from API
      fetch("/api/filter-sets")
        .then((r) => r.json())
        .then((data) => {
          const match = (data.filterSets ?? []).find(
            (fs: SavedFilterSet) => fs.id === filterSetId
          );
          if (match) {
            applyFilterSet(match.filters, store);
            onActiveFilterSetChange(match.id);
          }
        })
        .catch(() => {});
    } else if (filtersParam) {
      // Decode inline base64-encoded filters
      try {
        const decoded = JSON.parse(atob(filtersParam));
        if (Array.isArray(decoded)) {
          applyFilterSet(decoded, store);
        }
      } catch {
        // Invalid encoding, ignore
      }
    }
    // Run only on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/**
 * Serialize current filters to a shareable URL.
 * Import filtersToSpec from save-filter-set-dialog to use this.
 */
export function getShareableFilterUrl(filterSpecs: FilterSpec[]): string {
  if (filterSpecs.length === 0) return window.location.href;

  const url = new URL(window.location.href);
  url.searchParams.delete("filterSet");
  url.searchParams.set("filters", btoa(JSON.stringify(filterSpecs)));
  return url.toString();
}
