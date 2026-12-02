/**
 * Pivot table CSV export — reuses react-pivottable's own aggregation engine
 * (PivotData) so the exported CSV always matches exactly what the widget's
 * PivotTableUI is currently rendering.
 */
import { PivotData as PivotDataCtor, aggregators } from "react-pivottable/Utilities";

export interface PivotConfig {
  rows: string[];
  cols: string[];
  vals: string[];
  aggregatorName: string;
}

// The published @types/react-pivottable declares PivotData with no
// constructor args and no methods (the maintainers left it deliberately
// under-typed — see their own comment in Utilities.d.ts). This is the actual
// shape we rely on at runtime.
interface PivotDataInstance {
  getRowKeys(): string[][];
  getColKeys(): string[][];
  getAggregator(rowKey: string[], colKey: string[]): { value(): number };
}
interface PivotDataConstructor {
  new (props: {
    data: Record<string, unknown>[];
    rows: string[];
    cols: string[];
    vals: string[];
    aggregatorName: string;
    aggregators: Record<string, (vals: string[]) => () => { push(record: Record<string, unknown>): void; value(): number }>;
  }): PivotDataInstance;
}
const PivotData = PivotDataCtor as unknown as PivotDataConstructor;

// react-pivottable's own named aggregators (Count, Sum, Average, ...).
// Despite the @types declaration, this is the resolved dict at runtime, not
// a factory function. `.value()` always returns the raw unformatted number
// regardless of the display formatter baked into each template, so the CSV
// output is unaffected by react-pivottable's US-locale default formatting.
const AGGREGATORS = aggregators as unknown as Record<
  string,
  (vals: string[]) => () => { push(record: Record<string, unknown>): void; value(): number }
>;

function escapeCell(cell: unknown): string {
  const s = String(cell ?? "");
  return s.includes(",") || s.includes('"') || s.includes("\n")
    ? `"${s.replace(/"/g, '""')}"`
    : s;
}

/**
 * Build a CSV string from raw records and a pivot configuration, using the
 * same PivotData engine react-pivottable uses internally to render the table.
 */
export function buildPivotCsv(
  data: Record<string, unknown>[],
  config: PivotConfig
): string {
  const pivotData = new PivotData({
    data,
    rows: config.rows,
    cols: config.cols,
    vals: config.vals,
    aggregatorName: config.aggregatorName,
    aggregators: AGGREGATORS,
  });

  const rowKeys = pivotData.getRowKeys();
  const colKeys = pivotData.getColKeys();

  const rowKeysOrTotal = rowKeys.length > 0 ? rowKeys : [[]];
  // A trailing empty colKey ([]) asks getAggregator for the row's total
  // across all columns — append it as a "Total" column whenever there are
  // real column keys to total across.
  const colKeysWithTotal = colKeys.length > 0 ? [...colKeys, []] : [[]];

  const noDimensions = config.rows.length === 0 && colKeys.length === 0;
  const headerRow = noDimensions
    ? ["Total"]
    : [
        ...config.rows,
        ...colKeysWithTotal.map((ck) => (ck.length > 0 ? ck.join("-") : "Total")),
      ];

  const lines: string[] = [headerRow.map(escapeCell).join(",")];

  for (const rk of rowKeysOrTotal) {
    const cells: unknown[] = config.rows.length > 0 ? [...rk] : [];
    for (const ck of colKeysWithTotal) {
      cells.push(pivotData.getAggregator(rk, ck).value());
    }
    lines.push(cells.map(escapeCell).join(","));
  }

  // Grand total row (skip if there were no row dimensions — that row IS the
  // grand total already).
  if (config.rows.length > 0) {
    const totalCells: unknown[] = ["Total", ...config.rows.slice(1).map(() => "")];
    for (const ck of colKeysWithTotal) {
      totalCells.push(pivotData.getAggregator([], ck).value());
    }
    lines.push(totalCells.map(escapeCell).join(","));
  }

  return lines.join("\n");
}
