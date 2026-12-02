"use client";

import React, { useState, useRef } from "react";
import { toast } from "sonner";
import { Download, FileText, Image, Loader2 } from "lucide-react";
import {
  exportWidgetAsPng,
  buildCsvFromChartData,
  downloadCsv,
  isoToday,
  slugify,
} from "@/lib/dashboard/export-utils";

interface ExportButtonProps {
  /** ref to the widget card DOM element to capture for PNG */
  widgetRef: React.RefObject<HTMLElement | null>;
  title: string;
  /** Chart data for CSV export */
  data: { name: string; value: number }[];
  groupByLabel: string;
  valueLabel: string;
}

export function ExportButton({
  widgetRef,
  title,
  data,
  groupByLabel,
  valueLabel,
}: ExportButtonProps) {
  const [open, setOpen] = useState(false);
  const [exporting, setExporting] = useState<"png" | "csv" | null>(null);

  async function handlePng() {
    if (!widgetRef.current || exporting) return;
    setExporting("png");
    setOpen(false);
    try {
      await exportWidgetAsPng(widgetRef.current, title);
    } catch (e) {
      console.error("PNG export failed", e);
      toast.error("Export failed. Try again.");
    } finally {
      setExporting(null);
    }
  }

  function handleCsv() {
    if (exporting) return;
    setExporting("csv");
    setOpen(false);
    try {
      const csv = buildCsvFromChartData(data, groupByLabel, valueLabel);
      downloadCsv(csv, `${slugify(title)}-${isoToday()}.csv`);
    } catch (e) {
      console.error("CSV export failed", e);
      toast.error("Export failed. Try again.");
    } finally {
      setExporting(null);
    }
  }

  return (
    <div className="relative">
      <button
        onClick={() => setOpen(!open)}
        title="Export widget"
        className="p-1 rounded bg-surface shadow-sm border border-border"
      >
        {exporting ? (
          <Loader2 className="h-3 w-3 text-foreground-muted animate-spin" />
        ) : (
          <Download className="h-3 w-3 text-foreground-muted hover:text-accent" />
        )}
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-7 z-50 rounded-lg border border-border bg-surface shadow-lg py-1 w-36">
            <button
              onClick={handlePng}
              className="w-full px-3 py-1.5 text-xs text-left text-foreground hover:bg-background-hover flex items-center gap-2"
            >
              <Image className="h-3 w-3 shrink-0" />
              Download PNG
            </button>
            <button
              onClick={handleCsv}
              className="w-full px-3 py-1.5 text-xs text-left text-foreground hover:bg-background-hover flex items-center gap-2"
            >
              <FileText className="h-3 w-3 shrink-0" />
              Download CSV
            </button>
          </div>
        </>
      )}
    </div>
  );
}
