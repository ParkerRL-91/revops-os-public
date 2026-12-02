"use client";

import React, { useState } from "react";
import { Settings, ChevronDown } from "lucide-react";
import type { WidgetFormatting } from "@/lib/dashboard/number-format";

interface FormattingPanelProps {
  formatting: WidgetFormatting;
  onChange: (f: WidgetFormatting) => void;
  chartType: string;
  hasDateGroupBy: boolean;
}

const LABEL = "block text-xs font-medium text-foreground-secondary mb-1";
const INPUT =
  "w-full rounded-lg border border-border bg-background-secondary px-3 py-2 text-sm text-foreground focus:border-accent focus:ring-1 focus:ring-ring outline-none";
const TOGGLE_BASE =
  "relative inline-flex h-5 w-9 cursor-pointer rounded-full transition-colors focus:outline-none";

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <label className="flex items-center justify-between cursor-pointer select-none">
      <span className="text-sm text-foreground">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`${TOGGLE_BASE} ${checked ? "bg-accent" : "bg-border"}`}
      >
        <span
          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
            checked ? "translate-x-4" : "translate-x-0.5"
          }`}
        />
      </button>
    </label>
  );
}

function SectionHeader({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[11px] font-semibold uppercase tracking-wider text-foreground-muted mb-2">
      {children}
    </p>
  );
}

export function FormattingPanel({
  formatting,
  onChange,
  chartType,
  hasDateGroupBy,
}: FormattingPanelProps) {
  const [open, setOpen] = useState(false);
  const update = (patch: Partial<WidgetFormatting>) =>
    onChange({ ...formatting, ...patch });

  const isMetric = chartType === "metric_card";
  const isPie = chartType === "pie_chart" || chartType === "donut_chart";

  return (
    <div className="border-t border-border pt-3 mt-1">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-2 text-xs font-medium text-foreground-secondary hover:text-foreground w-full transition-colors"
      >
        <Settings className="h-3.5 w-3.5 shrink-0" />
        <span>Formatting options</span>
        <ChevronDown
          className={`h-3.5 w-3.5 ml-auto transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div className="mt-4 space-y-5">
          {/* 6.1 Number Format */}
          <div className="space-y-3">
            <SectionHeader>Number Format</SectionHeader>

            {/* Format type */}
            <div>
              <label className={LABEL}>Format</label>
              <div className="flex rounded-lg border border-border overflow-hidden text-sm">
                {(["number", "currency", "percentage"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => update({ numberFormat: f })}
                    className={`flex-1 py-1.5 text-center capitalize transition-colors ${
                      (formatting.numberFormat ?? "number") === f
                        ? "bg-accent text-white font-medium"
                        : "bg-background-secondary text-foreground-secondary hover:bg-background-hover"
                    }`}
                  >
                    {f === "number" ? "#" : f === "currency" ? "$" : "%"}
                  </button>
                ))}
              </div>
            </div>

            {/* Currency symbol — only for currency */}
            {formatting.numberFormat === "currency" && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className={LABEL}>Symbol</label>
                  <select
                    value={formatting.currencySymbol ?? "$"}
                    onChange={(e) => update({ currencySymbol: e.target.value })}
                    className={INPUT}
                  >
                    <option value="$">$ (USD)</option>
                    <option value="€">€ (EUR)</option>
                    <option value="£">£ (GBP)</option>
                    <option value="¥">¥ (JPY)</option>
                    <option value="CA$">CA$ (CAD)</option>
                  </select>
                </div>
                <div>
                  <label className={LABEL}>Placement</label>
                  <select
                    value={formatting.currencyPlacement ?? "prefix"}
                    onChange={(e) =>
                      update({
                        currencyPlacement: e.target.value as "prefix" | "suffix",
                      })
                    }
                    className={INPUT}
                  >
                    <option value="prefix">Before ($1,000)</option>
                    <option value="suffix">After (1,000 $)</option>
                  </select>
                </div>
              </div>
            )}

            {/* Decimal places */}
            <div>
              <label className={LABEL}>Decimal Places</label>
              <select
                value={String(formatting.decimalPlaces ?? "auto")}
                onChange={(e) => {
                  const v = e.target.value;
                  update({ decimalPlaces: v === "auto" ? "auto" : Number(v) });
                }}
                className={INPUT}
              >
                <option value="auto">Auto</option>
                <option value="0">0</option>
                <option value="1">1</option>
                <option value="2">2</option>
                <option value="3">3</option>
              </select>
            </div>

            {/* Thousands separator */}
            <Toggle
              label="Thousands separator (1,234)"
              checked={formatting.thousandsSeparator !== false}
              onChange={(v) => update({ thousandsSeparator: v })}
            />

            {/* Abbreviation */}
            <Toggle
              label="Abbreviate (1.2M, 500K)"
              checked={formatting.abbreviate === true}
              onChange={(v) => update({ abbreviate: v })}
            />

            {/* Prefix / suffix */}
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className={LABEL}>Prefix</label>
                <input
                  type="text"
                  maxLength={20}
                  value={formatting.prefix ?? ""}
                  onChange={(e) => update({ prefix: e.target.value })}
                  placeholder="e.g. ARR: "
                  className={INPUT}
                />
              </div>
              <div>
                <label className={LABEL}>Suffix</label>
                <input
                  type="text"
                  maxLength={20}
                  value={formatting.suffix ?? ""}
                  onChange={(e) => update({ suffix: e.target.value })}
                  placeholder="e.g. /mo"
                  className={INPUT}
                />
              </div>
            </div>
          </div>

          {/* 6.2 Null Value Display */}
          <div className="space-y-3">
            <SectionHeader>Null Values</SectionHeader>
            <div>
              <label className={LABEL}>Show nulls as</label>
              <select
                value={formatting.nullDisplay ?? "blank"}
                onChange={(e) =>
                  update({
                    nullDisplay: e.target.value as WidgetFormatting["nullDisplay"],
                  })
                }
                className={INPUT}
              >
                <option value="blank">Blank (hidden)</option>
                <option value="zero">Zero (0)</option>
                <option value="dash">Dash (—)</option>
                <option value="custom">Custom text</option>
              </select>
            </div>
            {formatting.nullDisplay === "custom" && (
              <div>
                <label className={LABEL}>Custom text</label>
                <input
                  type="text"
                  maxLength={10}
                  value={formatting.nullCustomText ?? ""}
                  onChange={(e) => update({ nullCustomText: e.target.value })}
                  placeholder="e.g. N/A"
                  className={INPUT}
                />
              </div>
            )}
          </div>

          {/* 6.3 Y Axis Range — not for metric_card or pie */}
          {!isMetric && !isPie && (
            <div className="space-y-3">
              <SectionHeader>Y Axis Range</SectionHeader>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className={LABEL}>Min</label>
                  <input
                    type="number"
                    value={
                      formatting.yAxisMin === "auto" || formatting.yAxisMin == null
                        ? ""
                        : formatting.yAxisMin
                    }
                    onChange={(e) =>
                      update({
                        yAxisMin: e.target.value === "" ? "auto" : Number(e.target.value),
                      })
                    }
                    placeholder="Auto"
                    className={INPUT}
                  />
                </div>
                <div>
                  <label className={LABEL}>Max</label>
                  <input
                    type="number"
                    value={
                      formatting.yAxisMax === "auto" || formatting.yAxisMax == null
                        ? ""
                        : formatting.yAxisMax
                    }
                    onChange={(e) =>
                      update({
                        yAxisMax: e.target.value === "" ? "auto" : Number(e.target.value),
                      })
                    }
                    placeholder="Auto"
                    className={INPUT}
                  />
                </div>
              </div>
              <Toggle
                label="Logarithmic scale"
                checked={formatting.logScale === true}
                onChange={(v) => update({ logScale: v })}
              />
            </div>
          )}

          {/* 6.4 Sort Order — not for date groupby */}
          {!hasDateGroupBy && (
            <div className="space-y-3">
              <SectionHeader>Sort Order</SectionHeader>
              <select
                value={formatting.sortOrder ?? "natural"}
                onChange={(e) =>
                  update({
                    sortOrder: e.target.value as WidgetFormatting["sortOrder"],
                  })
                }
                className={INPUT}
              >
                <option value="natural">Natural order</option>
                <option value="value_desc">By value ↓ (highest first)</option>
                <option value="value_asc">By value ↑ (lowest first)</option>
                <option value="label_asc">Label A → Z</option>
                <option value="label_desc">Label Z → A</option>
              </select>
            </div>
          )}

          {/* 6.5 Data Labels */}
          <div className="space-y-3">
            <SectionHeader>Data Labels</SectionHeader>
            <Toggle
              label="Show data labels"
              checked={formatting.showDataLabels === true}
              onChange={(v) => update({ showDataLabels: v })}
            />
            {formatting.showDataLabels && !isMetric && (
              <div>
                <label className={LABEL}>Label position</label>
                <select
                  value={formatting.dataLabelPosition ?? "outside_top"}
                  onChange={(e) =>
                    update({
                      dataLabelPosition: e.target
                        .value as WidgetFormatting["dataLabelPosition"],
                    })
                  }
                  className={INPUT}
                >
                  {isPie ? (
                    <>
                      <option value="outside_top">Outside with leader lines</option>
                      <option value="inside_center">Inside slice</option>
                    </>
                  ) : chartType === "line_chart" || chartType === "area_chart" ? (
                    <option value="on_point">On each point</option>
                  ) : (
                    <>
                      <option value="outside_top">Above bar</option>
                      <option value="inside_top">Inside top</option>
                      <option value="inside_center">Inside center</option>
                      <option value="inside_bottom">Inside bottom</option>
                    </>
                  )}
                </select>
              </div>
            )}
          </div>

          {/* 6.6 Max Categories — only for category groupby */}
          {!hasDateGroupBy && (
            <div className="space-y-3">
              <SectionHeader>Max Categories</SectionHeader>
              <div>
                <label className={LABEL}>
                  Show up to{" "}
                  <span className="font-semibold text-foreground">
                    {formatting.maxCategories ?? 20}
                  </span>{" "}
                  categories, group the rest as &quot;Other&quot;
                </label>
                <input
                  type="range"
                  min={3}
                  max={50}
                  value={formatting.maxCategories ?? 20}
                  onChange={(e) => update({ maxCategories: Number(e.target.value) })}
                  className="w-full accent-accent"
                />
                <div className="flex justify-between text-[11px] text-foreground-muted mt-0.5">
                  <span>3</span>
                  <span>50</span>
                </div>
              </div>
            </div>
          )}

          {/* 6.7 Color */}
          <div className="space-y-3">
            <SectionHeader>Color</SectionHeader>
            <div className="flex items-center gap-3">
              <input
                type="color"
                value={formatting.primaryColor ?? "#6366f1"}
                onChange={(e) => update({ primaryColor: e.target.value })}
                className="h-9 w-16 rounded cursor-pointer border border-border bg-background-secondary p-0.5"
                title="Pick a color"
              />
              <input
                type="text"
                value={formatting.primaryColor ?? "#6366f1"}
                onChange={(e) => {
                  const val = e.target.value;
                  if (/^#[0-9a-fA-F]{0,6}$/.test(val)) update({ primaryColor: val });
                }}
                placeholder="#6366f1"
                className="flex-1 rounded-lg border border-border bg-background-secondary px-3 py-2 text-sm font-mono text-foreground focus:border-accent focus:ring-1 focus:ring-ring outline-none"
                maxLength={7}
              />
            </div>
            {/* Preset palette */}
            <div className="flex flex-wrap gap-1.5">
              {[
                "#6366f1", "#8b5cf6", "#ec4899", "#f43f5e",
                "#f97316", "#eab308", "#22c55e", "#10b981",
                "#14b8a6", "#06b6d4", "#3b82f6", "#64748b",
              ].map((color) => (
                <button
                  key={color}
                  type="button"
                  title={color}
                  onClick={() => update({ primaryColor: color })}
                  className={`h-6 w-6 rounded-full border-2 transition-transform hover:scale-110 ${
                    formatting.primaryColor === color
                      ? "border-foreground scale-110"
                      : "border-transparent"
                  }`}
                  style={{ backgroundColor: color }}
                />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
