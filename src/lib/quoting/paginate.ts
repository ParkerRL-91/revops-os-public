/**
 * Pure pagination algorithm shared by the builder canvas so its page breaks fall
 * at the same boundaries the PDF print engine uses (see PDF_OVERRIDES in pdf.ts).
 *
 * Given the vertical offsets of every ALLOWED break boundary (the top of each
 * section, and — for a section taller than a page — the top of each heading and
 * paragraph inside it), it greedily fills each page with as much whole content as
 * fits, breaking only at a boundary. Consequences, matching the PDF cascade:
 *   - A section that fits on a page is never split — it moves whole to the next
 *     page (its start is the chosen boundary).
 *   - A section taller than a page breaks at the last heading/paragraph boundary
 *     that fits, so breaks fall before headings / between paragraphs.
 *   - A paragraph is never split unless it alone is taller than a page (then it
 *     unavoidably spills — we break at the next boundary past it).
 */
export function computePageBreaks(
  candidateOffsets: number[],
  pageHeight: number,
  totalHeight: number,
): number[] {
  if (pageHeight <= 0 || totalHeight <= 0) return [];

  const candidates = Array.from(new Set(candidateOffsets.filter((c) => c > 0))).sort(
    (a, b) => a - b,
  );

  const breaks: number[] = [];
  let pageStart = 0;
  // Safety bound against a pathological loop (each break must advance pageStart).
  const MAX_PAGES = 1000;

  while (pageStart + pageHeight < totalHeight - 1 && breaks.length < MAX_PAGES) {
    const limit = pageStart + pageHeight;

    // Preferred break: the last allowed boundary that fits on the current page.
    let chosen = -1;
    for (const c of candidates) {
      if (c > pageStart && c <= limit) chosen = c;
      else if (c > limit) break;
    }

    // Nothing fits (a single block is taller than a page): spill it and break at
    // the next boundary beyond the limit so we still make forward progress.
    if (chosen < 0) {
      chosen = candidates.find((c) => c > limit) ?? -1;
      if (chosen < 0) break;
    }

    breaks.push(Math.round(chosen));
    pageStart = chosen;
  }

  return breaks;
}
