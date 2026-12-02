"use client";

/**
 * Lazy-loaded AG Grid data table.
 *
 * Uses next/dynamic with ssr:false so that ag-grid (~2.5MB) is split into a
 * separate async chunk and does not inflate the initial JS bundle.
 * Also switched from AllCommunityModule to selective module registration
 * (ClientSideRowModel, CsvExport, TextFilter, NumberFilter, Pagination,
 * ColumnAutoSize) to further reduce the chunk size.
 *
 * All existing consumers import { DataTable } from "./data-table"
 * and get the lazy-loaded version automatically — no import changes needed.
 */

import dynamic from "next/dynamic";

export type { DataTableProps } from "./data-table-inner";

export const DataTable = dynamic(
  () =>
    import("./data-table-inner").then((m) => ({
      default: m.DataTable,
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
