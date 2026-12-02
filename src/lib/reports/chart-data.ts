/**
 * Report Chart Data Mapper — RevOps OS
 *
 * Report rows come from either a saved recipe or a pre-built report, each with
 * its own column aliases (e.g. "stage"/"total_value", "outcome"/"deal_count").
 * There is no fixed "group"/"value" shape to rely on, so this derives a
 * {name, value}[] series generically from whatever columns are actually present:
 *   - name  = first column whose values are non-numeric (a label/category)
 *   - value = first *other* column whose values are numeric (a measure)
 */

export interface ChartPoint {
  name: string;
  value: number;
}

function isNumericValue(v: unknown): boolean {
  if (typeof v === "number") return Number.isFinite(v);
  if (typeof v === "string" && v.trim() !== "") return Number.isFinite(Number(v));
  return false;
}

export function buildChartSeries(
  rows: Record<string, unknown>[],
  limit = 20
): ChartPoint[] {
  if (rows.length === 0) return [];

  const columns = Object.keys(rows[0]);

  const nameColumn = columns.find((col) =>
    rows.some((r) => r[col] !== null && r[col] !== undefined && !isNumericValue(r[col]))
  );

  const valueColumn = columns.find(
    (col) => col !== nameColumn && rows.some((r) => isNumericValue(r[col]))
  );

  if (!nameColumn || !valueColumn) return [];

  return rows
    .filter((r) => r[nameColumn] !== null && r[nameColumn] !== undefined)
    .map((r) => ({
      name: String(r[nameColumn]),
      value: Number(r[valueColumn]) || 0,
    }))
    .slice(0, limit);
}
