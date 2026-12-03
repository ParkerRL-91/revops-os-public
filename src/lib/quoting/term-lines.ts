/**
 * Term lines in the staged quote. Pure and client-safe.
 *
 * A recurring staged line covers its whole term (`termMonths`, e.g. 36): "Same every year". When a
 * rep chooses "Edit each year", it becomes one row per contract year sharing a `group` key: year 1
 * keeps the HubSpot line id, later years are new rows (split from the live line, so they start from
 * its list price). "Same every year" merges the rows back. At push time `shapeForPush` decides the
 * HubSpot shape: a group whose years are identical is written as ONE line with the whole term; a
 * group whose years differ is written as one 12-month line per year named "<product> – Year k".
 */
import { addYears, type StagedLine } from "./staged-lines";
import { parseYearName, yearName } from "./term";

/** The non-removed rows of each group, in year order (by start date, undated last). */
export function groupRows(lines: StagedLine[]): Map<string, StagedLine[]> {
  const groups = new Map<string, StagedLine[]>();
  for (const line of lines) {
    if (!line.group || line.removed) continue;
    const rows = groups.get(line.group) ?? [];
    rows.push(line);
    groups.set(line.group, rows);
  }
  for (const rows of groups.values()) rows.sort((a, b) => (a.startDate ?? "￿").localeCompare(b.startDate ?? "￿"));
  return groups;
}

/** Year k of N for a grouped row, or null. */
export function yearOf(lines: StagedLine[], key: string): { index: number; count: number } | null {
  const line = lines.find((l) => l.key === key);
  if (!line?.group) return null;
  const rows = groupRows(lines).get(line.group) ?? [];
  const index = rows.findIndex((r) => r.key === key);
  return index === -1 ? null : { index, count: rows.length };
}

const baseName = (name: string) => parseYearName(name)?.base ?? name;

/** A single recurring line of whole years (24 months or more) with a start date can be edited year by year. */
export function canEditByYear(line: StagedLine): boolean {
  const months = line.termMonths ?? 0;
  return !line.group && !line.removed && Boolean(line.frequency) && Boolean(line.startDate) && months >= 24 && months % 12 === 0;
}

/**
 * "Edit each year": the line becomes one row per contract year with identical values. Year 1 keeps
 * the line (and its HubSpot id); years 2..N are new rows a year apart, split from the live line
 * (or carrying the new line's uplift, one more year each).
 */
export function expandByYear(lines: StagedLine[], key: string, newKey: () => string): StagedLine[] {
  const line = lines.find((l) => l.key === key);
  if (!line || !canEditByYear(line)) return lines;
  const years = (line.termMonths as number) / 12;
  const group = newKey();
  const base = baseName(line.name);
  const rows: StagedLine[] = [{ ...line, group, termMonths: 12, name: yearName(base, 1) }];
  for (let k = 1; k < years; k++) {
    rows.push({
      key: newKey(),
      hubspotId: null,
      productId: line.productId,
      sku: line.sku,
      name: yearName(base, k + 1),
      quantity: line.quantity,
      startDate: addYears(line.startDate as string, k),
      uplift: line.hubspotId ? { percent: 0, year: k } : { percent: line.uplift?.percent ?? 0, year: (line.uplift?.year ?? 0) + k },
      baseline: null,
      removed: false,
      termMonths: 12,
      group,
      ...(line.hubspotId ? { splitFrom: line.hubspotId } : line.splitFrom ? { splitFrom: line.splitFrom } : {}),
      ...(line.discountPercent != null ? { discountPercent: line.discountPercent } : {}),
      ...(line.discountPerUnit != null ? { discountPerUnit: line.discountPerUnit } : {}),
      ...(line.frequency ? { frequency: line.frequency } : {}),
    });
  }
  return lines.flatMap((l) => (l.key === key ? rows : [l]));
}

/**
 * "Same every year": the group's rows become one line whose term is all the years, with year 1's
 * quantity and discount. The kept line is the first row that is already in HubSpot (so its id is
 * reused), else year 1; other live rows are marked removed (the push archives them) and other new
 * rows are dropped.
 */
export function mergeYears(lines: StagedLine[], group: string): StagedLine[] {
  const rows = groupRows(lines).get(group);
  if (!rows || rows.length === 0) return lines;
  const first = rows[0];
  const keeper = rows.find((r) => r.hubspotId) ?? first;
  const keeperRest: StagedLine = { ...keeper };
  delete keeperRest.group;
  const merged: StagedLine = {
    ...keeperRest,
    name: baseName(first.name),
    termMonths: 12 * rows.length,
    startDate: first.startDate,
    quantity: first.quantity,
    discountPercent: first.discountPercent ?? null,
    discountPerUnit: first.discountPerUnit ?? null,
    uplift: keeper.hubspotId ? null : first.uplift,
    ...(keeper.hubspotId ? {} : first.splitFrom ? { splitFrom: first.splitFrom } : {}),
  };
  const rowKeys = new Set(rows.map((r) => r.key));
  return lines.flatMap((l) => {
    if (l.key === keeper.key) return [merged];
    if (!rowKeys.has(l.key)) return [l];
    if (!l.hubspotId) return [];
    const rest: StagedLine = { ...l, removed: true };
    delete rest.group;
    return [rest];
  });
}

/**
 * Whether a group's years are all the same: one product, the same quantity and discount, the same
 * base price (the list price each year starts from: the live line's for a live or split row, the
 * catalog's or book's for a new row, uplift included), and start dates exactly a year apart.
 * `basePrice` returns null when a price is unknown, which counts as different.
 */
export function yearsAreIdentical(rows: StagedLine[], basePrice: (line: StagedLine) => number | null): boolean {
  if (rows.length < 2) return true;
  const first = rows[0];
  const firstPrice = basePrice(first);
  if (firstPrice === null || !first.startDate) return false;
  return rows.every(
    (row, k) =>
      row.productId === first.productId &&
      row.quantity === first.quantity &&
      (row.discountPercent ?? 0) === (first.discountPercent ?? 0) &&
      (row.discountPerUnit ?? 0) === (first.discountPerUnit ?? 0) &&
      basePrice(row) !== null &&
      Math.round((basePrice(row) as number) * 100) === Math.round(firstPrice * 100) &&
      row.startDate === addYears(first.startDate as string, k)
  );
}

export interface ShapeChange {
  kind: "merge" | "per_year";
  name: string;
  years: number;
}

/**
 * The lines the push writes: each group of identical years merges into one line with the whole
 * term; each group of different years stays one 12-month row per year, named "<product> – Year k".
 * A group left with one row becomes a plain line.
 */
export function shapeForPush(lines: StagedLine[], basePrice: (line: StagedLine) => number | null): { lines: StagedLine[]; changes: ShapeChange[] } {
  let shaped = lines;
  const changes: ShapeChange[] = [];
  for (const [group, rows] of groupRows(lines)) {
    const base = baseName(rows[0].name);
    if (rows.length === 1 || yearsAreIdentical(rows, basePrice)) {
      shaped = mergeYears(shaped, group);
      if (rows.length > 1) changes.push({ kind: "merge", name: base, years: rows.length });
      continue;
    }
    const keys = new Map(rows.map((r, k) => [r.key, k]));
    shaped = shaped.map((l) => (keys.has(l.key) ? { ...l, termMonths: 12, name: yearName(base, (keys.get(l.key) as number) + 1) } : l));
    changes.push({ kind: "per_year", name: base, years: rows.length });
  }
  return { lines: shaped, changes };
}
