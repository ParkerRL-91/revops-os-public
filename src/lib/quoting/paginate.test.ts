/**
 * Pagination algorithm (company-logo + pagination feature). Breaks fall only at
 * allowed boundaries, matching the PDF cascade: a section that fits is pushed
 * whole to the next page; an oversized section breaks at heading/paragraph
 * boundaries; a block taller than a page spills at the next boundary.
 */
import { describe, it, expect } from 'vitest';
import { computePageBreaks } from './paginate';

describe('computePageBreaks', () => {
  it('returns no breaks when everything fits on one page', () => {
    expect(computePageBreaks([100, 200], 1000, 500)).toEqual([]);
  });

  it('pushes a whole section to the next page rather than splitting it', () => {
    // Section boundaries at 200, 900, 1400; page height 1000, total 1500.
    // The break is the last section start that fits (900), so the 900→1400
    // section moves whole to page 2 instead of being cut at 1000.
    expect(computePageBreaks([200, 900, 1400], 1000, 1500)).toEqual([900]);
  });

  it('breaks at heading/paragraph boundaries inside an oversized section', () => {
    expect(computePageBreaks([300, 600, 1200, 1800, 2400], 1000, 2500)).toEqual([
      600, 1200, 1800,
    ]);
  });

  it('spills a single block taller than a page and keeps making progress', () => {
    expect(computePageBreaks([800, 1600], 500, 2000)).toEqual([800, 1600]);
  });

  it('ignores non-positive offsets and de-duplicates boundaries', () => {
    expect(computePageBreaks([0, -5, 900, 900], 1000, 1500)).toEqual([900]);
  });

  it('is a no-op for degenerate inputs', () => {
    expect(computePageBreaks([500], 0, 1000)).toEqual([]);
    expect(computePageBreaks([500], 1000, 0)).toEqual([]);
  });
});
