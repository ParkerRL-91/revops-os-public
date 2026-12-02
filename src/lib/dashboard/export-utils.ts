/**
 * Widget export utilities — PNG (via html-to-image) and CSV.
 */

export function slugify(str: string): string {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function isoToday(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Export a DOM element as a PNG with an injected footer.
 * Dynamically imports html-to-image to keep the bundle light.
 */
export async function exportWidgetAsPng(
  element: HTMLElement,
  title: string
): Promise<void> {
  const today = isoToday();

  // Inject footer
  const footer = document.createElement("div");
  footer.style.cssText =
    "padding:4px 12px;font-size:10px;color:var(--color-foreground-muted,#888);" +
    "border-top:1px solid var(--color-border,#e2e8f0);margin-top:8px;";
  footer.textContent = `RevOps OS — ${today}`;
  element.appendChild(footer);

  try {
    const { toPng } = await import("html-to-image");
    const dataUrl = await toPng(element, {
      pixelRatio: 2,
      skipAutoScale: false,
    });
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = `${slugify(title)}-${today}.png`;
    link.click();
  } finally {
    element.removeChild(footer);
  }
}

/**
 * Build a CSV string from name/value data with human-readable headers.
 * Values are kept as raw numbers (no currency symbols or K/M abbreviations).
 */
export function buildCsvFromChartData(
  data: { name: string; value: number }[],
  groupByLabel: string,
  valueLabel: string
): string {
  const escapeCell = (cell: string | number) => {
    const s = String(cell);
    return s.includes(",") || s.includes('"') || s.includes("\n")
      ? `"${s.replace(/"/g, '""')}"`
      : s;
  };

  const header = [escapeCell(groupByLabel), escapeCell(valueLabel)].join(",");
  const rows = data.map((row) =>
    [escapeCell(row.name), escapeCell(row.value)].join(",")
  );
  return [header, ...rows].join("\n");
}

/**
 * Build a CSV string from a table of records (data_table widget).
 */
export function buildCsvFromTableData(
  data: Record<string, unknown>[],
  columns: string[]
): string {
  const escapeCell = (cell: unknown) => {
    const s = String(cell ?? "");
    return s.includes(",") || s.includes('"') || s.includes("\n")
      ? `"${s.replace(/"/g, '""')}"`
      : s;
  };

  const header = columns.map(escapeCell).join(",");
  const rows = data.map((row) =>
    columns.map((col) => escapeCell(row[col])).join(",")
  );
  return [header, ...rows].join("\n");
}

/**
 * Trigger a CSV file download in the browser.
 */
export function downloadCsv(csv: string, filename: string): void {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
