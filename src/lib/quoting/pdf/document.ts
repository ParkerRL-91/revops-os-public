/**
 * Standalone quote document HTML for PDF export.
 * The same shared renderer primitives as the builder preview (render-doc.ts) feed one HTML
 * string plus a print stylesheet; rendering to bytes lives behind PdfRenderer (renderer.ts).
 */
import { readFileSync } from "fs";
import path from "path";
import type { ColumnConfig, HeaderConfig } from "../templates";
import {
  buildRenderedHeader,
  buildRenderedTable,
  totalRowLayout,
  type HeaderContext,
} from "../render-doc";
import { escapeHtml } from "../render";
import { defaultStyle, presetClass, styleCssVarString, type QuotingStyleValues } from "../style";
import type { QuotingLineItem } from "../types";
import { DOCUMENT_FONTS, fontFaceBlock } from "../document-css";
import { looksStylesheet } from "../quote-looks";

// ── Document HTML ──────────────────────────────────────────────────────────────

export interface QuoteDocumentSection {
  name: string;
  /** Sanitized section body HTML (already vetted by assembleQuoteContent). */
  html: string;
}

export interface QuoteDocumentInput {
  title: string;
  columnConfig: ColumnConfig;
  headerConfig: HeaderConfig;
  lineItems: QuotingLineItem[];
  header: HeaderContext;
  sections: QuoteDocumentSection[];
  /** Look-and-feel choices; defaults applied when absent. */
  style?: QuotingStyleValues;
  /** Company logo as a base64 data URI (letterhead), inlined for headless Chromium. */
  logoDataUri?: string | null;
}

/**
 * Print stylesheet — US Letter page, margins, keep sections off page
 * seams. Every preset difference is a CSS variable set by styleCssVars() on the
 * document root, so the SAME markup renders each preset identically here and on
 * the builder canvas.
 */
const PDF_OVERRIDES = `
  /* The look CSS (quote-looks.ts) styles a fixed 816x1056 on-screen page; for the
     PDF we let the print engine paginate: real margins per page, natural flow,
     and sections kept off page seams. */
  html, body { margin: 0; padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  /* page margins come from puppeteer's page.pdf({margin}); the look's own page
     padding is reset so it does not stack on top. */
  .quote { width: auto; min-height: 0; padding: 0; overflow: visible; }
  /* Pagination cascade. A section that fits stays whole and is pushed to the next
     page rather than split (break-inside: avoid). When a section is taller than a
     page, Chromium must break it: headings keep with the content that follows
     (break-after: avoid) so breaks fall BEFORE a heading, and where there are no
     headings, breaks fall between paragraphs — a paragraph is never split unless
     it alone exceeds a page (break-inside: avoid + orphans/widows). */
  .q-section, .q-sign { page-break-inside: avoid; break-inside: avoid; }
  .q-sheading { break-after: avoid; }
  .q-sbody h1, .q-sbody h2, .q-sbody h3, .q-sbody h4 { break-inside: avoid; break-after: avoid; }
  .q-sbody p, .q-sbody li { break-inside: avoid; orphans: 2; widows: 2; }
  /* Column's rail is an absolute pseudo-element; position:fixed makes Chromium
     repeat it on every printed page. */
  .q-note { display: block; font-size: 0.8em; font-weight: normal; font-style: italic; opacity: 0.8; margin-top: 2px; }
  .look-column::before, .look-column::after { position: fixed; }
`;

// The bundled display faces, embedded as base64 so headless Chromium renders
// them with no network access. Built once, lazily, from public/fonts (the same
// files the canvas serves by URL — identical bytes → identical rendering).
let cachedFontFaceCss: string | null = null;
function pdfFontFaceCss(): string {
  if (cachedFontFaceCss !== null) return cachedFontFaceCss;
  const dir = path.join(process.cwd(), "public", "fonts");
  cachedFontFaceCss = DOCUMENT_FONTS.map((f) => {
    const b64 = readFileSync(path.join(dir, f.file)).toString("base64");
    return fontFaceBlock(f.family, f.weight, `"data:font/woff2;base64,${b64}"`);
  }).join("\n");
  return cachedFontFaceCss;
}

function renderHeaderHtml(headerConfig: HeaderConfig, header: HeaderContext): string {
  const fields = buildRenderedHeader(headerConfig, header);
  if (fields.length === 0) return "";
  const cells = fields
    .map(
      (field) =>
        `<div class="q-field"><span class="q-flabel">${escapeHtml(field.label)}</span>` +
        `<span class="q-fval">${escapeHtml(field.value)}</span></div>`,
    )
    .join("");
  return `<div class="q-fields">${cells}</div>`;
}

function renderTableHtml(
  lineItems: QuotingLineItem[],
  columnConfig: ColumnConfig,
  currency: string,
): string {
  const table = buildRenderedTable(lineItems, columnConfig, currency);
  if (table.columns.length === 0) return "";

  const termCol = (key: string) => key === "recurringBillingPeriod" || key === "term";
  const head = table.columns
    .map(
      (column) =>
        `<th class="q-th${column.numeric ? " q-th-num" : ""}">${escapeHtml(column.label)}</th>`,
    )
    .join("");

  const rows = table.rows
    .map(
      (row) =>
        `<tr class="q-row">${row.cells
          .map((cell, i) => {
            if (i === 0) {
              const note = row.note ? `<span class="q-note">${escapeHtml(row.note)}</span>` : "";
              return `<td class="q-cell"><span class="q-item">${escapeHtml(cell.value)}</span>${note}</td>`;
            }
            const cls = cell.numeric ? " q-num" : termCol(table.columns[i]?.key) ? " q-term" : "";
            return `<td class="q-cell${cls}">${escapeHtml(cell.value)}</td>`;
          })
          .join("")}</tr>`,
    )
    .join("");

  let foot = "";
  if (table.showTotalRow) {
    // The value goes under the money column, wherever the template put it. One row per totals-block
    // entry: sub-rows first, the grand total (TCV) last, as the on-screen document does.
    const { labelSpan, trailingSpan } = totalRowLayout(table.columns);
    foot = `<tfoot>${table.totalRows
      .map((row) => {
        const label = labelSpan > 0 ? `<td class="q-total-label" colspan="${labelSpan}">${escapeHtml(row.label)}</td>` : "";
        const value = `<td class="q-total-val q-num">${escapeHtml(row.value)}</td>`;
        const trailing =
          trailingSpan > 0
            ? labelSpan > 0
              ? `<td colspan="${trailingSpan}"></td>`
              : `<td class="q-total-label" colspan="${trailingSpan}">${escapeHtml(row.label)}</td>`
            : "";
        return `<tr class="${row.grand ? "q-total" : "q-subtotal"}" data-total="${row.key}">${label}${value}${trailing}</tr>`;
      })
      .join("")}</tfoot>`;
  }

  return `<table class="q-table"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody>${foot}</table>`;
}

function renderSectionsHtml(sections: QuoteDocumentSection[]): string {
  if (sections.length === 0) return "";
  const inner = sections
    .map(
      (section) =>
        `<section class="q-section"><h2 class="q-sheading">${escapeHtml(section.name)}</h2>` +
        // Section bodies are already sanitized upstream (assembleQuoteContent).
        `<div class="q-sbody">${section.html}</div></section>`,
    )
    .join("");
  return `<div class="q-sections">${inner}</div>`;
}

function renderSignatureHtml(): string {
  const col = (cap: string) => `<div class="q-sign-col"><div class="q-sign-line"></div><span class="q-sign-cap">${cap}</span></div>`;
  return (
    `<div class="q-sign"><div class="q-sign-title">Acceptance</div><div class="q-sign-rows">` +
    col("Authorized signature") +
    col("Name and title") +
    col("Date") +
    `</div></div>`
  );
}

/**
 * Builds the full standalone HTML document for the quote — the same header,
 * products table, and ordered sections the builder preview shows, plus a
 * signature block and the print stylesheet.
 */
export function buildQuoteDocumentHtml(input: QuoteDocumentInput): string {
  const style = input.style ?? defaultStyle();
  const headerHtml = renderHeaderHtml(input.headerConfig, { ...input.header, lineItems: input.header.lineItems ?? input.lineItems });
  const tableHtml = renderTableHtml(input.lineItems, input.columnConfig, input.header.currency);
  const sectionsHtml = renderSectionsHtml(input.sections);
  const signatureHtml = renderSignatureHtml();
  const brandHtml = style.showLogo
    ? `<div class="q-brand">${escapeHtml(input.header.company.name || "Quote")}</div>`
    : "";
  // Company logo letterhead, above the brand block. Data URI so it renders in
  // headless Chromium (no reliable network), mirroring the base64 fonts.
  const logoHtml = input.logoDataUri
    ? `<div class="q-logo"><img src="${input.logoDataUri}" alt="" /></div>`
    : "";

  return (
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" />` +
    `<title>${escapeHtml(input.title)}</title>` +
    `<style>${pdfFontFaceCss()}${looksStylesheet()}${PDF_OVERRIDES}</style></head>` +
    `<body><article class="${presetClass(style)}" style="${styleCssVarString(style)}">` +
    logoHtml +
    brandHtml +
    `<div class="q-titlewrap"><h1 class="q-title">${escapeHtml(input.title)}</h1></div>` +
    headerHtml +
    tableHtml +
    sectionsHtml +
    signatureHtml +
    `</article></body></html>`
  );
}
