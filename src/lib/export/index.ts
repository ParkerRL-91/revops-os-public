"use client";

// jspdf / jspdf-autotable / html2canvas are imported DYNAMICALLY inside the
// export functions rather than at module top-level. jspdf's node entry pulls
// in fflate's worker_threads Worker(code, { eval: true }) path, which
// Turbopack's SSR bundler cannot statically resolve — a top-level import here
// poisons the server-side compile of every page that (transitively) imports
// this module, 500ing the whole dev server. Dynamic import keeps
// these client-only libraries out of the SSR module graph entirely; they load
// on first use in a browser event handler.

// ─── CSV Export ──────────────────────────────────────────────────

export function exportToCsv(
  data: Record<string, unknown>[],
  filename: string
) {
  if (data.length === 0) return;

  const headers = Object.keys(data[0]);
  const rows = data.map((row) =>
    headers.map((h) => {
      const val = row[h];
      if (val == null) return "";
      const str = String(val);
      if (str.includes(",") || str.includes('"') || str.includes("\n")) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    })
  );

  // Unnumbered CSV — raw data only, no row numbers
  const csvContent = [
    headers.join(","),
    ...rows.map((r) => r.join(",")),
  ].join("\n");

  downloadFile(csvContent, `${filename}.csv`, "text/csv;charset=utf-8;");
}

// ─── PDF Export (bundled jsPDF + autoTable, no CDN dependency) ───

export async function exportToPdf(
  data: Record<string, unknown>[],
  title: string,
  filename: string,
  metadata?: {
    description?: string;
    generatedAt?: string;
    filters?: string;
  }
): Promise<void> {
  if (data.length === 0) return;

  const [{ jsPDF }, { default: autoTable }] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);
  const doc = new jsPDF({ orientation: "landscape" });

  // Title
  doc.setFontSize(18);
  doc.setTextColor(17, 24, 39);
  doc.text(title, 14, 20);

  // Metadata
  let yOffset = 28;
  doc.setFontSize(10);
  doc.setTextColor(107, 114, 128);

  if (metadata?.description) {
    doc.text(metadata.description, 14, yOffset);
    yOffset += 6;
  }

  const timestamp = metadata?.generatedAt ?? new Date().toLocaleString();
  doc.text(`Generated: ${timestamp}`, 14, yOffset);
  yOffset += 4;

  if (metadata?.filters) {
    doc.text(`Filters: ${metadata.filters}`, 14, yOffset);
    yOffset += 4;
  }

  // Table
  const headers = Object.keys(data[0]);
  const rows = data.map((row) =>
    headers.map((h) => String(row[h] ?? ""))
  );

  autoTable(doc, {
    head: [headers],
    body: rows,
    startY: yOffset + 4,
    theme: "grid",
    headStyles: {
      fillColor: [99, 102, 241],
      textColor: [255, 255, 255],
      fontSize: 9,
      fontStyle: "bold",
    },
    bodyStyles: { fontSize: 8, textColor: [55, 65, 81] },
    alternateRowStyles: { fillColor: [249, 250, 251] },
    styles: { cellPadding: 3, lineWidth: 0.1, lineColor: [229, 231, 235] },
    margin: { top: 10, left: 14, right: 14 },
  });

  // Footer
  const pageCount = doc.getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    doc.setFontSize(8);
    doc.setTextColor(156, 163, 175);
    doc.text(
      `RevOps OS — ${title} — Page ${i} of ${pageCount}`,
      14,
      doc.internal.pageSize.height - 10
    );
  }

  doc.save(`${filename}.pdf`);
}

// ─── PNG Export (bundled html2canvas, no CDN dependency) ─────────

export async function exportToPng(
  element: HTMLElement,
  filename: string
): Promise<void> {
  const { default: html2canvas } = await import("html2canvas");
  const canvas = await html2canvas(element, {
    scale: 2,
    backgroundColor: "#ffffff",
    logging: false,
    useCORS: true,
  });

  const link = document.createElement("a");
  link.download = `${filename}.png`;
  link.href = canvas.toDataURL("image/png");
  link.click();
}

// ─── Helpers ─────────────────────────────────────────────────────

function downloadFile(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
