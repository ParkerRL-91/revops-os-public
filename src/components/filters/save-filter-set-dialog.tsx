"use client";

import { useState, useRef, useEffect } from "react";
import { X, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import type { GlobalFilters } from "@/lib/stores/filters";

export interface FilterSetSpec {
  field: string;
  op: string;
  value: string | string[] | null;
}

export function filtersToSpec(filters: GlobalFilters): FilterSetSpec[] {
  const specs: FilterSetSpec[] = [];

  if (filters.dateRange) {
    specs.push({ field: "dateRange", op: "eq", value: filters.dateRange });
  }
  if (filters.dateRange === "custom" && filters.customStartDate && filters.customEndDate) {
    specs.push({ field: "customStartDate", op: "eq", value: filters.customStartDate });
    specs.push({ field: "customEndDate", op: "eq", value: filters.customEndDate });
  }
  if (filters.pipelineIds.length > 0) {
    specs.push({ field: "pipelineIds", op: "in", value: filters.pipelineIds });
  }
  if (filters.ownerIds.length > 0) {
    specs.push({ field: "ownerIds", op: "in", value: filters.ownerIds });
  }
  if (filters.dealStages.length > 0) {
    specs.push({ field: "dealStages", op: "in", value: filters.dealStages });
  }

  return specs;
}

interface SaveFilterSetDialogProps {
  open: boolean;
  onClose: () => void;
  currentFilters: GlobalFilters;
  /** If set, we're editing an existing filter set */
  editingId?: string;
  editingName?: string;
  editingScope?: string;
  editingIsShared?: boolean;
  onSaved: () => void;
}

export function SaveFilterSetDialog({
  open,
  onClose,
  currentFilters,
  editingId,
  editingName,
  editingScope,
  editingIsShared,
  onSaved,
}: SaveFilterSetDialogProps) {
  const [name, setName] = useState(editingName ?? "");
  const [scope, setScope] = useState<"global" | "dashboard-specific">(
    (editingScope as "global" | "dashboard-specific") ?? "global"
  );
  const [isShared, setIsShared] = useState(editingIsShared ?? false);
  const [saving, setSaving] = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setName(editingName ?? "");
      setScope((editingScope as "global" | "dashboard-specific") ?? "global");
      setIsShared(editingIsShared ?? false);
      setTimeout(() => inputRef.current?.focus(), 100);
    }
  }, [open, editingName, editingScope, editingIsShared]);

  if (!open) return null;

  const handleSave = async () => {
    if (!name.trim()) {
      toast.error("Please enter a name for this filter set");
      return;
    }

    setSaving(true);
    try {
      const filterSpecs = filtersToSpec(currentFilters);
      const method = editingId ? "PUT" : "POST";
      const body = editingId
        ? { id: editingId, name: name.trim(), filters: filterSpecs, scope, isShared }
        : { name: name.trim(), filters: filterSpecs, scope, isShared };

      const res = await fetch("/api/filter-sets", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "Failed to save");
      }

      toast.success(editingId ? "Filter set updated" : "Filter set saved");
      onSaved();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save filter set");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onClick={(e) => {
        if (e.target === overlayRef.current) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-xl border border-border bg-surface p-6 shadow-xl">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-lg font-semibold text-foreground">
            {editingId ? "Edit Filter Set" : "Save Current Filters"}
          </h3>
          <button
            onClick={onClose}
            className="rounded p-1 text-foreground-secondary hover:bg-surface-hover"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4">
          {/* Name */}
          <div>
            <Label htmlFor="filter-set-name" className="text-sm font-medium text-foreground-secondary">
              Name
            </Label>
            <Input
              ref={inputRef}
              id="filter-set-name"
              placeholder="e.g., Q2 Enterprise Pipeline"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSave();
              }}
              className="mt-1"
            />
          </div>

          {/* Scope */}
          <div>
            <Label className="text-sm font-medium text-foreground-secondary">
              Available on
            </Label>
            <div className="mt-2 flex gap-3">
              <label className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
                <input
                  type="radio"
                  name="scope"
                  checked={scope === "global"}
                  onChange={() => setScope("global")}
                  className="accent-accent"
                />
                All pages
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
                <input
                  type="radio"
                  name="scope"
                  checked={scope === "dashboard-specific"}
                  onChange={() => setScope("dashboard-specific")}
                  className="accent-accent"
                />
                This page only
              </label>
            </div>
          </div>

          {/* Shared toggle */}
          <label className="flex cursor-pointer items-center gap-3">
            <input
              type="checkbox"
              checked={isShared}
              onChange={(e) => setIsShared(e.target.checked)}
              className="h-4 w-4 rounded accent-accent"
            />
            <span className="text-sm text-foreground">Share with team</span>
          </label>

          {/* Active filters summary */}
          <div className="rounded-lg bg-surface-hover/50 px-3 py-2">
            <p className="text-xs font-medium text-foreground-secondary">Filters to save:</p>
            <div className="mt-1 flex flex-wrap gap-1">
              {filtersToSpec(currentFilters).map((f, i) => (
                <span
                  key={i}
                  className="inline-flex items-center rounded-full bg-accent-light px-2 py-0.5 text-xs font-medium text-accent"
                >
                  {f.field}: {Array.isArray(f.value) ? f.value.join(", ") : f.value}
                </span>
              ))}
              {filtersToSpec(currentFilters).length === 0 && (
                <span className="text-xs text-foreground-muted">No filters configured</span>
              )}
            </div>
          </div>
        </div>

        <div className="mt-6 flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" onClick={handleSave} disabled={saving}>
            <Save className="mr-1.5 h-3.5 w-3.5" />
            {saving ? "Saving..." : editingId ? "Update" : "Save"}
          </Button>
        </div>
      </div>
    </div>
  );
}
