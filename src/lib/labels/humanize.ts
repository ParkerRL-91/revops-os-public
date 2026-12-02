/**
 * Humanize a HubSpot CONSTANT_CASE enum value for display.
 *
 * HubSpot enumeration properties (industry, deal type, lead status, …) store
 * values like "COMPUTER_SOFTWARE". Widgets and the datasets detail table
 * should show "Computer Software" while keeping the raw value as the key for
 * drill-down filtering.
 *
 * Only CONSTANT_CASE strings are transformed: at least two characters, all
 * uppercase letters/digits/underscores, containing at least one underscore or
 * being a single all-caps word. Anything already mixed-case, spaced, or
 * lowercase (a name, a date, a number, an already-readable label) is returned
 * untouched so we never mangle values that don't need it.
 */
export function humanizeEnumValue(raw: unknown): string {
  if (typeof raw !== "string") return String(raw ?? "");
  const s = raw.trim();
  if (s.length < 2) return s;
  // CONSTANT_CASE: only A-Z, 0-9, underscore; must contain a letter.
  if (!/^[A-Z0-9_]+$/.test(s)) return s;
  if (!/[A-Z]/.test(s)) return s;
  return s
    .split("_")
    .filter((w) => w.length > 0)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}
