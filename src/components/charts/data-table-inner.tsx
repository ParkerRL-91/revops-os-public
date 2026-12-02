"use client";

import { AgGridReact } from "ag-grid-react";
import {
  ModuleRegistry,
  themeQuartz,
  ClientSideRowModelModule,
  CsvExportModule,
  TextFilterModule,
  NumberFilterModule,
  PaginationModule,
  ColumnAutoSizeModule,
  type GridReadyEvent,
} from "ag-grid-community";
import { useMemo, useCallback } from "react";
import { useTheme } from "next-themes";

// Register only the modules we use — avoids pulling in the entire AllCommunityModule bundle
ModuleRegistry.registerModules([
  ClientSideRowModelModule,
  CsvExportModule,
  TextFilterModule,
  NumberFilterModule,
  PaginationModule,
  ColumnAutoSizeModule,
]);

// Create dark theme variant using ag-grid's built-in dark mode params
const gridThemeLight = themeQuartz;
const gridThemeDark = themeQuartz.withParams({
  backgroundColor: "var(--surface, #141416)",
  foregroundColor: "var(--foreground, #ececef)",
  headerBackgroundColor: "var(--background-secondary, #111113)",
  headerTextColor: "var(--foreground-secondary, #a1a1aa)",
  borderColor: "var(--border, rgba(255, 255, 255, 0.08))",
  rowHoverColor: "var(--surface-hover, #1c1c1f)",
  selectedRowBackgroundColor: "var(--accent-light, rgba(129, 140, 248, 0.12))",
  oddRowBackgroundColor: "transparent",
  headerFontWeight: 600,
});

export interface DataTableProps {
  data: Record<string, unknown>[];
  columns?: { field: string; headerName?: string; width?: number; valueFormatter?: (params: { value: unknown }) => string }[];
  height?: number | string;
  loading?: boolean;
  pageSize?: number;
  /**
   * hands back a CSV exporter once the grid is ready, so a parent (the
   * datasets detail grid) can wire an "Export CSV" button to the grid's own
   * exportDataAsCsv — the already-registered CsvExportModule — without owning
   * the grid API itself.
   */
  onExportReady?: (exportCsv: (fileName?: string) => void) => void;
}

export function DataTable({
  data,
  columns,
  height = 400,
  loading = false,
  pageSize = 25,
  onExportReady,
}: DataTableProps) {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";

  const onGridReady = useCallback(
    (event: GridReadyEvent) => {
      onExportReady?.((fileName?: string) => event.api.exportDataAsCsv({ fileName }));
    },
    [onExportReady],
  );

  const columnDefs = useMemo(() => {
    if (columns && columns.length > 0) {
      return columns.map((c) => ({
        field: c.field,
        headerName: c.headerName || c.field,
        width: c.width,
        sortable: true,
        filter: true,
        resizable: true,
        valueFormatter: c.valueFormatter,
      }));
    }
    // Auto-detect columns from data.
    if (data.length === 0) return [];
    // union keys across a sample of the first 50 rows, not row 0 alone
    // ragged datasets (a column absent from the first row) otherwise drop that
    // column entirely. Preserve first-seen order for stable layout.
    const sample = data.slice(0, 50);
    const keys: string[] = [];
    const seen = new Set<string>();
    for (const row of sample) {
      for (const key of Object.keys(row)) {
        if (!seen.has(key)) {
          seen.add(key);
          keys.push(key);
        }
      }
    }
    return keys.map((key) => {
      // aggregation outputs arrive as numeric strings from JSONB. A column
      // whose sampled non-empty values are all numeric-looking gets a numeric
      // comparator + filter so sorting is numeric, not lexical ("100" < "9").
      const isNumeric = sample.some((r) => {
        const v = r[key];
        return v !== null && v !== undefined && v !== "" && !isNaN(Number(v));
      }) && sample.every((r) => {
        const v = r[key];
        return v === null || v === undefined || v === "" || !isNaN(Number(v));
      });
      return {
        field: key,
        headerName: key.replace(/_/g, " ").replace(/\b\w/g, (l) => l.toUpperCase()),
        sortable: true,
        filter: isNumeric ? "agNumberColumnFilter" : true,
        resizable: true,
        ...(isNumeric
          ? {
              comparator: (a: unknown, b: unknown) => {
                const na = a === null || a === undefined || a === "" ? NaN : Number(a);
                const nb = b === null || b === undefined || b === "" ? NaN : Number(b);
                if (isNaN(na) && isNaN(nb)) return 0;
                if (isNaN(na)) return -1;
                if (isNaN(nb)) return 1;
                return na - nb;
              },
            }
          : {}),
      };
    });
  }, [columns, data]);

  return (
    <div style={{ height, width: "100%" }}>
      <AgGridReact
        rowData={data}
        columnDefs={columnDefs}
        onGridReady={onGridReady}
        loading={loading}
        rowHeight={34}
        headerHeight={36}
        pagination
        paginationPageSize={pageSize}
        paginationPageSizeSelector={[10, 25, 50, 100]}
        domLayout={typeof height === "string" && height === "auto" ? "autoHeight" : undefined}
        theme={isDark ? gridThemeDark : gridThemeLight}
      />
    </div>
  );
}
