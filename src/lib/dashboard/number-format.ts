// Number formatting utility for dashboard widgets

export interface WidgetFormatting {
  numberFormat?: "number" | "currency" | "percentage";
  currencySymbol?: string;       // "$", "€", "£", "¥"
  currencyPlacement?: "prefix" | "suffix";
  decimalPlaces?: number | "auto"; // 0, 1, 2, 3, "auto"
  thousandsSeparator?: boolean;  // default true
  abbreviate?: boolean;          // K/M/B abbreviation, default false
  prefix?: string;               // free text, max 20 chars
  suffix?: string;               // free text, max 20 chars
  nullDisplay?: "blank" | "zero" | "dash" | "custom";
  nullCustomText?: string;
  yAxisMin?: number | "auto";
  yAxisMax?: number | "auto";
  logScale?: boolean;
  sortOrder?: "value_desc" | "value_asc" | "label_asc" | "label_desc" | "natural";
  showDataLabels?: boolean;
  dataLabelPosition?: "outside_top" | "inside_top" | "inside_center" | "inside_bottom" | "on_point";
  maxCategories?: number;        // 3-50, default 20
  primaryColor?: string;         // hex color string
}

function roundTo(n: number, decimalPlaces: number | "auto" | undefined): number {
  const d = typeof decimalPlaces === "number" ? decimalPlaces : 1;
  return Math.round(n * Math.pow(10, d)) / Math.pow(10, d);
}

function formatNumber(value: number, fmt: WidgetFormatting): string {
  const prefix = fmt.prefix || "";
  const suffix = fmt.suffix || "";

  // Abbreviation takes precedence and bypasses toLocaleString
  if (fmt.abbreviate) {
    if (Math.abs(value) >= 1_000_000_000) {
      const abbr = roundTo(value / 1_000_000_000, fmt.decimalPlaces);
      return applySymbol(`${prefix}${abbr}B${suffix}`, fmt);
    }
    if (Math.abs(value) >= 1_000_000) {
      const abbr = roundTo(value / 1_000_000, fmt.decimalPlaces);
      return applySymbol(`${prefix}${abbr}M${suffix}`, fmt);
    }
    if (Math.abs(value) >= 1_000) {
      const abbr = roundTo(value / 1_000, fmt.decimalPlaces);
      return applySymbol(`${prefix}${abbr}K${suffix}`, fmt);
    }
  }

  const decimals =
    fmt.decimalPlaces === "auto"
      ? Number.isInteger(value) ? 0 : 2
      : (fmt.decimalPlaces ?? 0);

  const formatted = value.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: fmt.thousandsSeparator !== false,
  });

  if (fmt.numberFormat === "currency") {
    const sym = fmt.currencySymbol ?? "$";
    const withSym =
      fmt.currencyPlacement === "suffix"
        ? `${formatted} ${sym}`
        : `${sym}${formatted}`;
    return `${prefix}${withSym}${suffix}`;
  }

  if (fmt.numberFormat === "percentage") {
    return `${prefix}${formatted}%${suffix}`;
  }

  return `${prefix}${formatted}${suffix}`;
}

function applySymbol(abbreviated: string, fmt: WidgetFormatting): string {
  if (fmt.numberFormat === "currency") {
    const sym = fmt.currencySymbol ?? "$";
    // Insert symbol around the prefix
    const prefix = fmt.prefix || "";
    const rest = abbreviated.slice(prefix.length);
    return fmt.currencyPlacement === "suffix"
      ? `${prefix}${rest} ${sym}`
      : `${prefix}${sym}${rest}`;
  }
  if (fmt.numberFormat === "percentage") {
    // Already has suffix; add % before any user suffix
    const suffix = fmt.suffix || "";
    if (suffix && abbreviated.endsWith(suffix)) {
      const base = abbreviated.slice(0, -suffix.length);
      return `${base}%${suffix}`;
    }
    return `${abbreviated}%`;
  }
  return abbreviated;
}

export function formatWidgetValue(
  value: number | null | undefined,
  fmt: WidgetFormatting = {}
): string {
  if (value === null || value === undefined) {
    switch (fmt.nullDisplay) {
      case "zero":   return formatNumber(0, fmt);
      case "dash":   return "—";
      case "custom": return fmt.nullCustomText || "—";
      case "blank":
      default:       return "";
    }
  }
  return formatNumber(value, fmt);
}

// ─── Sorting helpers ──────────────────────────────────────────────────────────

export function sortChartData(
  data: { name: string; value: number }[],
  sortOrder: WidgetFormatting["sortOrder"]
): { name: string; value: number }[] {
  if (!sortOrder || sortOrder === "natural") return data;
  const sorted = [...data];
  if (sortOrder === "value_desc") sorted.sort((a, b) => b.value - a.value);
  else if (sortOrder === "value_asc") sorted.sort((a, b) => a.value - b.value);
  else if (sortOrder === "label_asc") sorted.sort((a, b) => a.name.localeCompare(b.name));
  else if (sortOrder === "label_desc") sorted.sort((a, b) => b.name.localeCompare(a.name));
  return sorted;
}

// ─── Max-categories grouping ──────────────────────────────────────────────────

export function applyMaxCategories(
  data: { name: string; value: number }[],
  maxCategories: number = 20
): { name: string; value: number }[] {
  if (data.length <= maxCategories) return data;
  const visible = data.slice(0, maxCategories - 1);
  const rest = data.slice(maxCategories - 1);
  const otherValue = rest.reduce((sum, d) => sum + d.value, 0);
  return [...visible, { name: `Other (${rest.length} more)`, value: otherValue }];
}
