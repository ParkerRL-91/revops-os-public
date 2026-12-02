/**
 * Client-safe value formatting. Uses only `Intl`, so it runs in the browser and on the server alike.
 *
 * The locale is fixed to en-US to keep the current look ("$146,154", "58.6%"); only the currency
 * varies per tenant (HubSpot `accountInfo.companyCurrency`, org config `homeCurrency`).
 */

/** Shown for a missing value (null, undefined, NaN, a non-numeric string): an em dash. */
export const EMPTY_VALUE = "—";

export const DEFAULT_CURRENCY = "USD";

const LOCALE = "en-US";

export type ValueFormat = "currency" | "number" | "integer" | "percent" | "days";

export interface MoneyFormatOptions {
  /** Default 0 ("$146,154"); with `compact`, default 1 ("$146.2K"). */
  maximumFractionDigits?: number;
  /** Compact notation: "$1.2M", "€146.2K". */
  compact?: boolean;
  /** Returned for a missing value. Default: the em dash. */
  empty?: string;
}

/** Values the formatters accept: numbers, numeric strings (postgres `numeric`), or nothing. */
export type FormattableValue = number | string | null | undefined;

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function clampDigits(digits: number | undefined, fallback: number): number {
  if (typeof digits !== "number" || !Number.isFinite(digits)) return fallback;
  return Math.min(20, Math.max(0, Math.trunc(digits)));
}

// ---------------------------------------------------------------------------
// Currency codes
// ---------------------------------------------------------------------------

let supportedCurrencies: Set<string> | null | undefined;

/** The engine's ISO 4217 list, or null when `Intl.supportedValuesOf` is unavailable (older browsers). */
function currencyList(): Set<string> | null {
  if (supportedCurrencies === undefined) {
    try {
      const supportedValuesOf = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
      supportedCurrencies = typeof supportedValuesOf === "function" ? new Set(supportedValuesOf.call(Intl, "currency")) : null;
    } catch {
      supportedCurrencies = null;
    }
  }
  return supportedCurrencies;
}

/**
 * The upper-case ISO 4217 code for `code` ("eur", " EUR " -> "EUR"), or null when it is not a
 * known currency code. Never throws.
 */
export function normalizeCurrencyCode(code: unknown): string | null {
  if (typeof code !== "string") return null;
  const upper = code.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(upper)) return null;
  const list = currencyList();
  if (list) return list.has(upper) ? upper : null;
  try {
    new Intl.NumberFormat(LOCALE, { style: "currency", currency: upper });
    return upper;
  } catch {
    return null;
  }
}

/** True for a known ISO 4217 currency code (case and surrounding whitespace are ignored). */
export function isValidCurrencyCode(code: unknown): code is string {
  return normalizeCurrencyCode(code) !== null;
}

// ---------------------------------------------------------------------------
// Cached Intl.NumberFormat instances
// ---------------------------------------------------------------------------

const formatters = new Map<string, Intl.NumberFormat>();

function cached(key: string, create: () => Intl.NumberFormat): Intl.NumberFormat {
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = create();
    formatters.set(key, formatter);
  }
  return formatter;
}

function currencyFormatter(currency: string, digits: number, compact: boolean): Intl.NumberFormat {
  return cached(`currency|${currency}|${digits}|${compact ? "compact" : "standard"}`, () => {
    // Show the currency's minor units up to `digits` ("$1,234.50", but "¥1,234"). Setting the
    // minimum explicitly also avoids a RangeError on engines where maximum < the currency default.
    const minorUnits =
      new Intl.NumberFormat(LOCALE, { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
    return new Intl.NumberFormat(LOCALE, {
      style: "currency",
      currency,
      minimumFractionDigits: compact ? 0 : Math.min(minorUnits, digits),
      maximumFractionDigits: digits,
      ...(compact ? { notation: "compact" as const } : {}),
    });
  });
}

function decimalFormatter(digits: number, compact = false): Intl.NumberFormat {
  return cached(`decimal|${digits}|${compact ? "compact" : "standard"}`, () =>
    new Intl.NumberFormat(LOCALE, {
      minimumFractionDigits: 0,
      maximumFractionDigits: digits,
      ...(compact ? { notation: "compact" as const } : {}),
    })
  );
}

function percentFormatter(): Intl.NumberFormat {
  return cached("percent|1", () =>
    new Intl.NumberFormat(LOCALE, { style: "percent", minimumFractionDigits: 0, maximumFractionDigits: 1 })
  );
}

// ---------------------------------------------------------------------------
// Public formatters
// ---------------------------------------------------------------------------

/**
 * Formats money in `currency` (ISO 4217, default USD): `formatMoney(146153.7, "EUR")` -> "€146,154".
 *
 * A missing value gives `opts.empty` (default the em dash). An invalid or unknown currency code never
 * throws: the result is the code followed by the plain number ("XYZ 1,234").
 */
export function formatMoney(
  value: FormattableValue,
  currency: string | null = DEFAULT_CURRENCY,
  opts: MoneyFormatOptions = {}
): string {
  const n = toFiniteNumber(value);
  if (n === null) return opts.empty ?? EMPTY_VALUE;
  const compact = opts.compact === true;
  const digits = clampDigits(opts.maximumFractionDigits, compact ? 1 : 0);
  const requested = typeof currency === "string" && currency.trim() !== "" ? currency.trim() : DEFAULT_CURRENCY;
  const code = normalizeCurrencyCode(requested);
  if (code) {
    try {
      return currencyFormatter(code, digits, compact).format(n);
    } catch {
      // Fall through to the plain rendering below
    }
  }
  return `${requested} ${decimalFormatter(digits, compact).format(n)}`;
}

/**
 * Formats a metric value by kind:
 * - `currency`: `formatMoney` in `currency` (default USD);
 * - `number`: up to 2 decimals ("1,234.57");
 * - `integer`: rounded ("1,235");
 * - `percent`: a fraction, since HubSpot probabilities are 0..1 (0.586 -> "58.6%");
 * - `days`: rounded with a unit ("48 days", "1 day").
 *
 * null, undefined, NaN and non-numeric strings give the em dash.
 */
export function formatValue(value: FormattableValue, format: ValueFormat, currency?: string | null): string {
  const n = toFiniteNumber(value);
  if (n === null) return EMPTY_VALUE;
  switch (format) {
    case "currency":
      return formatMoney(n, currency ?? DEFAULT_CURRENCY);
    case "integer":
      return decimalFormatter(0).format(n);
    case "percent":
      return percentFormatter().format(n);
    case "days": {
      const days = decimalFormatter(0).format(n);
      return `${days} ${days === "1" || days === "-1" ? "day" : "days"}`;
    }
    case "number":
    default:
      return decimalFormatter(2).format(n);
  }
}

/** A whole count with grouping ("14,289"); a missing value gives the em dash. */
export function formatCount(value: FormattableValue): string {
  return formatValue(value, "integer");
}
