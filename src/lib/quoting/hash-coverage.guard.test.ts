// @vitest-environment node
/**
 * Guard: the content hash an approval is granted against must cover every field the PDF
 * renders. For each built-in column, each header key, a CRM header path and a custom `prop:`
 * column, any change that alters the rendered value must alter the hash (the quote date is the
 * one named exclusion). A new column or header key that the hash does not see fails here.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { contentHash } from "./approvals";
import { HASH_EXCLUDED_HEADER_KEYS, hashHeaderMap } from "./assembly";
import { buildRenderedHeader, buildRenderedTable, deriveCell, type HeaderContext } from "./render-doc";
import { COLUMN_KEYS, HEADER_KEYS, type ColumnConfig, type ColumnField, type HeaderConfig } from "./templates";
import type { QuotingLineItem } from "./types";

const ITEM: QuotingLineItem = {
  id: "li1",
  sku: "SEAT",
  name: "Seat license",
  productId: "p1",
  amount: 200,
  quantity: 2,
  price: 100,
  recurringBillingPeriod: "annually",
  termMonths: 12,
  startDate: "2027-01-01",
  props: { term_months: "12" },
};

const HEADER: HeaderContext = {
  deal: { po_number: "PO-1" },
  company: { name: "Acme Co", domain: "acme.example" },
  currency: "USD",
  validUntil: "2026-12-31",
  quoteDate: "2026-11-08",
  repName: "Pat Rep",
  lineItems: [ITEM],
};

const LINE_ITEM_MUTATIONS: Array<[string, (item: QuotingLineItem) => QuotingLineItem]> = [
  ["name", (i) => ({ ...i, name: `${i.name} Pro` })],
  ["sku", (i) => ({ ...i, sku: `${i.sku}-2` })],
  ["quantity", (i) => ({ ...i, quantity: i.quantity + 1 })],
  ["amount", (i) => ({ ...i, amount: i.amount + 50 })],
  ["price", (i) => ({ ...i, price: (i.price ?? 0) + 5 })],
  ["recurringBillingPeriod", (i) => ({ ...i, recurringBillingPeriod: "monthly" })],
  ["props", (i) => ({ ...i, props: { term_months: "24" } })],
  // The term the Term and Term total columns render.
  ["termMonths", (i) => ({ ...i, termMonths: 36 })],
  ["startDate", (i) => ({ ...i, startDate: "2027-02-01" })],
  ["termYear", (i) => ({ ...i, termYear: { index: 1, count: 3 } })],
];

const HEADER_MUTATIONS: Array<[string, (h: HeaderContext) => HeaderContext]> = [
  ["validUntil", (h) => ({ ...h, validUntil: "2027-01-31" })],
  ["quoteDate", (h) => ({ ...h, quoteDate: "2026-11-09" })],
  ["currency", (h) => ({ ...h, currency: "EUR" })],
  ["company", (h) => ({ ...h, company: { name: "Globex", domain: "globex.example" } })],
  ["repName", (h) => ({ ...h, repName: "Sam Rep" })],
  ["deal", (h) => ({ ...h, deal: { po_number: "PO-2" } })],
  // The Contract term field is derived from the lines.
  ["lineItems", (h) => ({ ...h, lineItems: [{ ...ITEM, termMonths: 36 }] })],
];

function hashOf(columnConfig: ColumnConfig, headerConfig: HeaderConfig, header: HeaderContext, item: QuotingLineItem): string {
  return contentHash({
    sections: [{ sectionId: "terms", name: "Terms", html: "<p>Net 30</p>" }],
    title: "Quote",
    validUntil: header.validUntil,
    templateId: "t1",
    templateVersion: 1,
    lineItems: [item],
    header: hashHeaderMap({ headerConfig, columnConfig, header, lineItems: [item] }),
  });
}

const columnsOf = (column: ColumnField): ColumnConfig => ({ columns: [column], showTotalRow: true }) as ColumnConfig;

describe("content hash covers the cross-currency pin note the quote renders", () => {
  const columnConfig = columnsOf({ key: "name", enabled: true } as ColumnField);
  const pinned = (pin: QuotingLineItem["currencyMismatchPin"]): QuotingLineItem => ({ ...ITEM, currencyMismatchPin: pin });
  const render = (item: QuotingLineItem) => buildRenderedTable([item], columnConfig, "USD").rows[0].note;

  it.each([
    ["a pin appearing", undefined, { unitPrice: 700, currency: "EUR" }],
    ["the pin price changing", { unitPrice: 700, currency: "EUR" }, { unitPrice: 800, currency: "EUR" }],
    ["the pin currency changing", { unitPrice: 700, currency: "EUR" }, { unitPrice: 700, currency: "GBP" }],
  ])("%s changes the rendered note and the hash", (_name, before, after) => {
    expect(render(pinned(after))).not.toBe(render(pinned(before)));
    expect(hashOf(columnConfig, [], HEADER, pinned(after))).not.toBe(hashOf(columnConfig, [], HEADER, pinned(before)));
  });
});

describe("content hash covers the PDF's rendered field set", () => {
  const columns: ColumnField[] = [
    ...COLUMN_KEYS.map((key) => ({ key, enabled: true }) as ColumnField),
    { key: "prop:term_months", enabled: true, propType: "string" } as ColumnField,
  ];

  it.each(columns.map((c) => [c.key, c] as const))("column %s: every change to its rendered cell changes the hash", (_key, column) => {
    const config = columnsOf(column);
    const header: HeaderConfig = [];
    let rendersFromSomething = false;
    for (const [field, mutate] of LINE_ITEM_MUTATIONS) {
      const next = mutate(ITEM);
      if (deriveCell(next, column, "USD") === deriveCell(ITEM, column, "USD")) continue;
      rendersFromSomething = true;
      expect(hashOf(config, header, HEADER, next), `${column.key} renders ${field} but the hash ignores it`).not.toBe(
        hashOf(config, header, HEADER, ITEM)
      );
    }
    expect(rendersFromSomething).toBe(true);
  });

  const headerKeys = [...HEADER_KEYS, "deal.po_number", "company.domain"];
  it.each(headerKeys)("header %s: every change to its rendered value changes the hash unless named as excluded", (key) => {
    // Contract term pinned off unless it is the key under test, so the read-time default does not add it.
    const config: HeaderConfig = [{ key, enabled: true }, ...(key === "contractTerm" ? [] : [{ key: "contractTerm", enabled: false }])] as HeaderConfig;
    const columnConfig = columnsOf({ key: "name", enabled: true } as ColumnField);
    let rendersFromSomething = false;
    for (const [source, mutate] of HEADER_MUTATIONS) {
      const next = mutate(HEADER);
      if (JSON.stringify(buildRenderedHeader(config, next)) === JSON.stringify(buildRenderedHeader(config, HEADER))) continue;
      rendersFromSomething = true;
      const before = hashHeaderMap({ headerConfig: config, columnConfig, header: HEADER, lineItems: [ITEM] });
      const after = hashHeaderMap({ headerConfig: config, columnConfig, header: next, lineItems: [ITEM] });
      if (HASH_EXCLUDED_HEADER_KEYS.includes(key)) {
        expect(after, `${key} is excluded and must not reach the hash`).toEqual(before);
      } else {
        expect(after, `${key} renders ${source} but the hash map ignores it`).not.toEqual(before);
      }
    }
    expect(rendersFromSomething).toBe(true);
  });

  it("excludes only the quote date", () => {
    expect([...HASH_EXCLUDED_HEADER_KEYS]).toEqual(["quoteDate"]);
  });
});

describe("every contentHash call site passes both header and lineItems", () => {
  const ROOTS = ["src/lib/quoting", "src/app/api/quoting"];
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      return statSync(full).isDirectory() ? walk(full) : /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
    });

  /** The argument text of each `contentHash(` call, balanced on parentheses. */
  function callArgs(src: string): string[] {
    const out: string[] = [];
    const re = /\bcontentHash\(/g;
    for (let m = re.exec(src); m; m = re.exec(src)) {
      if (/function\s+$/.test(src.slice(Math.max(0, m.index - 20), m.index))) continue;
      let depth = 1;
      let i = m.index + m[0].length;
      for (; i < src.length && depth > 0; i++) {
        if (src[i] === "(") depth++;
        else if (src[i] === ")") depth--;
      }
      out.push(src.slice(m.index + m[0].length, i - 1));
    }
    return out;
  }

  // service.ts has its own contentHash(payload): a draft fingerprint on the quote row that no
  // approval or export gate reads. Only the approvals hash is in scope.
  const IMPORTS_APPROVAL_HASH = /import\s*\{[^}]*\bcontentHash\b[^}]*\}\s*from\s*["'](?:\.\/approvals|@\/lib\/quoting\/approvals)["']/;

  it("finds the call sites and each names header and lineItems", () => {
    const calls = ROOTS.flatMap((root) => walk(path.resolve(process.cwd(), root)))
      .map((file) => ({ file, src: readFileSync(file, "utf8") }))
      .filter(({ src }) => IMPORTS_APPROVAL_HASH.test(src))
      .flatMap(({ file, src }) => callArgs(src).map((args) => ({ file: path.relative(process.cwd(), file), args })));
    expect(calls.length).toBeGreaterThan(0);
    const missing = calls.filter((c) => !/\blineItems\s*:/.test(c.args) || !/\bheader\s*:/.test(c.args)).map((c) => c.file);
    expect(missing, "contentHash called without header or lineItems").toEqual([]);
  });
});
