"use client";

/**
 * Lazy-loaded react-pivottable widget — mirrors the DataTable split
 * (data-table.tsx / data-table-inner.tsx) so react-pivottable's drag'n'drop
 * UI is code-split into its own async chunk rather than inflating the
 * initial dashboard bundle.
 */

import dynamic from "next/dynamic";

export type { PivotTableState, PivotTableWidgetInnerProps } from "./pivot-table-widget-inner";

export const PivotTableWidget = dynamic(
  () =>
    import("./pivot-table-widget-inner").then((m) => ({
      default: m.PivotTableWidgetInner,
    })),
  {
    ssr: false,
    loading: () => (
      <div
        className="animate-pulse rounded bg-background-tertiary"
        style={{ height: 400, width: "100%" }}
      />
    ),
  }
);
