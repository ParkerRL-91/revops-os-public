import type { EntryError } from "./price-book";

const PATH = /^((?:[A-Za-z]+(?:\[\d+\])?)(?:\.[A-Za-z]+(?:\[\d+\])?)*): (.*)$/;

const PART_LABELS: Record<string, string> = {
  upTo: "“Up to”",
  unitPrice: "unit price",
  flatPrice: "price",
  blockSize: "block size",
  amount: "amount",
  percent: "percent",
  mode: "tier type",
  tiers: "tiers",
};

const MESSAGE_REWRITES: Array<[RegExp, string]> = [
  [/^last tier must be null \(unbounded\)$/, "must be left blank on the last tier, so that tier covers every larger quantity"],
  [/^must be a finite number \(only the last tier may be null\)$/, "needs a quantity; only the last tier is left blank"],
  [/^must be strictly greater than the previous tier$/, "must be more than the tier before it"],
  [/^block pricing requires a positive blockSize$/, "must be more than zero"],
  [/^requires at least one currency entry$/, "needs an amount"],
  [/^must be a finite number$/, "needs a number"],
  [/^must be greater than 0$/, "must be more than zero"],
  [/^must be 0 or greater$/, "must be zero or more"],
  [/^must be a number between 0 and 100$/, "must be between 0 and 100"],
  [/^discount requires exactly one of "percent" or "amount"$/, "needs a percent or an amount"],
  [/^must be a non-empty array$/, "need at least one tier"],
  [/^missing required field "type"$/, "needs a price model or a discount"],
  [/^must be an object$/, "is incomplete"],
];

export function entryFieldLabel(path: string): string {
  const words: string[] = [];
  let currency: string | null = null;
  let price = false;
  for (const segment of path.split(".")) {
    const m = /^([A-Za-z]+)(?:\[(\d+)\])?$/.exec(segment);
    if (!m) continue;
    const [, name, index] = m;
    if (/^[A-Z]{3}$/.test(name)) currency = name;
    else if (name === "steps") {
      if (index === undefined) words.push("the entry");
      else if (index === "0") price = true;
      else words.push(`discount ${index}`);
    } else if (name === "minLine") words.push("the product minimum");
    else if (name === "tiers" && index !== undefined) words.push(`tier ${Number(index) + 1}`);
    else words.push(PART_LABELS[name] ?? name);
  }
  if (price && words.length === 0) words.push("the price");
  else if (price && !words[0].startsWith("tier")) words.unshift("the");
  const label = words.join(" ") + (currency ? ` (${currency})` : "");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

const sentence = (text: string) => {
  const t = text.trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
};

/**
 * Turns a validation error into a sentence an admin can act on, for example
 * `steps[0]: tiers[2].upTo: last tier must be null (unbounded)` becomes
 * `Tier 3 “Up to” must be left blank on the last tier, so that tier covers every larger quantity.`
 */
export function describeEntryError(raw: EntryError): string {
  // validateEntry strips the engine's "action" prefix, which leaves step-level messages starting with ": ".
  const error = { ...raw, message: raw.message.replace(/^:\s*/, "") };
  const nested = PATH.exec(error.message);
  if (nested) {
    const path = nested[1].startsWith("steps") || nested[1].startsWith("minLine") ? nested[1] : `${error.field}.${nested[1]}`;
    let rest = nested[2];
    for (const [pattern, replacement] of MESSAGE_REWRITES) rest = rest.replace(pattern, replacement);
    return sentence(`${entryFieldLabel(path)} ${rest}`);
  }
  for (const [pattern, replacement] of MESSAGE_REWRITES) {
    if (pattern.test(error.message)) return sentence(`${entryFieldLabel(error.field)} ${error.message.replace(pattern, replacement)}`);
  }
  // Messages written for people already read well; name the field only when it is more specific than a step.
  if (/^(steps(\[\d+\])?|minLine)$/.test(error.field)) return sentence(error.message);
  return sentence(`${entryFieldLabel(error.field)}: ${error.message}`);
}

export function describeMissingCurrency(missing: { currency: string; fields: string[] }): string {
  const names = missing.fields.map((f) => entryFieldLabel(f).replace(` (${missing.currency})`, "").toLowerCase());
  return `${missing.currency} is ticked, but ${names.join(", ")} ${names.length === 1 ? "has" : "have"} no ${missing.currency} amount. A ${missing.currency} deal would ignore this whole entry, so fill in every ${missing.currency} amount or untick ${missing.currency}.`;
}
