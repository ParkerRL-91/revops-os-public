"use client";

import { LayoutGrid } from "lucide-react";
import { DASHBOARD_PRESETS, type DashboardPreset } from "@/lib/dashboard/presets";

interface PresetSelectorProps {
  activePresetId: string | null;
  onSelect: (preset: DashboardPreset | null) => void;
}

export function PresetSelector({ activePresetId, onSelect }: PresetSelectorProps) {
  return (
    <div className="flex items-center gap-1.5 rounded-lg border border-border bg-background-secondary p-1">
      <button
        onClick={() => onSelect(null)}
        className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors flex items-center gap-1.5 ${
          activePresetId === null
            ? "bg-surface text-foreground shadow-sm"
            : "text-foreground-secondary hover:text-foreground"
        }`}
      >
        <LayoutGrid className="h-3.5 w-3.5" />
        Custom
      </button>
      {DASHBOARD_PRESETS.map((preset) => (
        <button
          key={preset.id}
          onClick={() => onSelect(preset)}
          title={preset.description}
          className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
            activePresetId === preset.id
              ? "bg-surface text-foreground shadow-sm"
              : "text-foreground-secondary hover:text-foreground"
          }`}
        >
          {preset.name}
        </button>
      ))}
    </div>
  );
}
