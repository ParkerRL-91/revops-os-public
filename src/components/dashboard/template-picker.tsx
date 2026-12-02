"use client";

import { useState } from "react";
import {
  BarChart3,
  Trophy,
  TrendingUp,
  Target,
  ArrowRight,
  Heart,
  Users,
  Calendar,
  Briefcase,
  Plus,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { DASHBOARD_TEMPLATES, instantiateTemplate } from "@/lib/dashboard/templates";
import type { DashboardTemplate } from "@/lib/dashboard/templates";

const ICON_MAP: Record<string, React.ElementType> = {
  BarChart3,
  Trophy,
  TrendingUp,
  Target,
  ArrowRight,
  Heart,
  Users,
  Calendar,
  Briefcase,
  Plus,
};

const CATEGORY_COLORS: Record<string, string> = {
  pipeline: "text-blue-500",
  sales: "text-amber-500",
  revenue: "text-emerald-500",
  forecast: "text-purple-500",
  team: "text-cyan-500",
  executive: "text-rose-500",
  blank: "text-foreground-muted",
};

interface TemplatePickerProps {
  onSelect: (name: string, config: { widgets: unknown[]; filters: unknown[] }) => void;
  onCancel: () => void;
}

export function TemplatePicker({ onSelect, onCancel }: TemplatePickerProps) {
  const [selectedTemplate, setSelectedTemplate] = useState<DashboardTemplate | null>(null);
  const [dashboardName, setDashboardName] = useState("");

  function handleConfirm() {
    if (!selectedTemplate || !dashboardName.trim()) return;
    const config = instantiateTemplate(selectedTemplate);
    onSelect(dashboardName.trim(), config);
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-foreground">Choose a Template</h2>
        <p className="text-sm text-foreground-secondary">
          Start with a pre-built RevOps dashboard or create a blank one.
        </p>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
        {DASHBOARD_TEMPLATES.map((template) => {
          const Icon = ICON_MAP[template.icon] ?? BarChart3;
          const isSelected = selectedTemplate?.id === template.id;
          const colorClass = CATEGORY_COLORS[template.category] ?? "text-foreground-secondary";

          return (
            <Card
              key={template.id}
              className={`cursor-pointer transition-all hover:shadow-md ${
                isSelected
                  ? "border-accent ring-1 ring-accent shadow-md"
                  : "border-border hover:border-accent-muted"
              }`}
              onClick={() => {
                setSelectedTemplate(template);
                if (!dashboardName || DASHBOARD_TEMPLATES.some((t) => t.name === dashboardName)) {
                  setDashboardName(template.name);
                }
              }}
            >
              <CardContent className="p-4 flex flex-col items-center text-center gap-2">
                <div className={`p-2 rounded-lg bg-background-secondary ${colorClass}`}>
                  <Icon className="h-5 w-5" />
                </div>
                <p className="text-sm font-medium text-foreground leading-tight">
                  {template.name}
                </p>
                <p className="text-[11px] text-foreground-muted leading-snug">
                  {template.description}
                </p>
                {template.widgets.length > 0 && (
                  <span className="text-[10px] text-foreground-secondary bg-background-secondary rounded px-1.5 py-0.5">
                    {template.widgets.length} widgets
                  </span>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {selectedTemplate && (
        <div className="flex items-end gap-3">
          <div className="flex-1">
            <label className="text-xs font-medium text-foreground-secondary mb-1 block">
              Dashboard Name
            </label>
            <input
              type="text"
              value={dashboardName}
              onChange={(e) => setDashboardName(e.target.value)}
              className="w-full rounded-lg border border-border px-3 py-2 text-sm"
              placeholder="Enter dashboard name..."
              autoFocus
            />
          </div>
          <Button onClick={handleConfirm} disabled={!dashboardName.trim()}>
            Create Dashboard
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}
