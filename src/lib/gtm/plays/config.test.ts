/**
 * The play config parser.
 *
 * This reads rows written by older builds and by hand, so the tests are written as the failure
 * it exists to prevent: a missing key becoming `undefined`, a falsy check reading that as "no",
 * and a run prospecting a customer because nobody wrote `suppressCustomers: true`.
 */
import { describe, expect, it } from "vitest";
import {
  parseTitles,
  DEFAULT_ENRICHMENT,
  DEFAULT_MAX_ACCOUNTS,
  DEFAULT_OUTPUT_COLUMNS,
  MAX_ACCOUNTS_CEILING,
  MAX_PEOPLE_PER_ACCOUNT,
  billableSteps,
  parsePlayConfig,
} from "./config";
import { DEFAULT_SUPPRESSION_POLICY } from "@/lib/gtm/suppression";

describe("parsing a play config", () => {
  it("fills an empty config with the safe defaults rather than leaving holes", () => {
    const c = parsePlayConfig({});
    expect(c.suppression).toEqual(DEFAULT_SUPPRESSION_POLICY);
    expect(c.enrichment).toEqual(DEFAULT_ENRICHMENT);
    expect(c.output).toEqual({ maxAccounts: DEFAULT_MAX_ACCOUNTS, columns: [...DEFAULT_OUTPUT_COLUMNS] });
    expect(c.origin).toBe("manual");
  });

  it("never throws on a config that is not an object at all", () => {
    // A run that cannot start is worse than one that starts conservatively and says so.
    for (const junk of [null, undefined, 42, "nope", []]) {
      expect(() => parsePlayConfig(junk)).not.toThrow();
      expect(parsePlayConfig(junk).suppression.suppressCustomers).toBe(true);
    }
  });

  it("keeps customers and open deals suppressed when the stored policy says nothing", () => {
    // The whole point: a missing key must not read as "do not suppress".
    const c = parsePlayConfig({ suppression: { suppressRecentLossDays: 30 } });
    expect(c.suppression.suppressCustomers).toBe(true);
    expect(c.suppression.suppressOpenDeals).toBe(true);
    expect(c.suppression.suppressRecentLossDays).toBe(30);
  });

  it("honors an explicit false, because an author may genuinely mean it", () => {
    const c = parsePlayConfig({ suppression: { suppressCustomers: false } });
    expect(c.suppression.suppressCustomers).toBe(false);
  });

  it("rejects an ambiguous-match policy it does not recognize", () => {
    expect(parsePlayConfig({ suppression: { ambiguousMatchPolicy: "yolo" } }).suppression.ambiguousMatchPolicy).toBe(
      "review"
    );
    expect(parsePlayConfig({ suppression: { ambiguousMatchPolicy: "suppress" } }).suppression.ambiguousMatchPolicy).toBe(
      "suppress"
    );
  });

  it("clamps an account ceiling nobody should be able to type past", () => {
    // Apollo bills per page, so a broad audience with no ceiling is an open-ended invoice.
    expect(parsePlayConfig({ output: { maxAccounts: 999_999 } }).output.maxAccounts).toBe(MAX_ACCOUNTS_CEILING);
    expect(parsePlayConfig({ output: { maxAccounts: 0 } }).output.maxAccounts).toBe(1);
    expect(parsePlayConfig({ output: { maxAccounts: "fifty" } }).output.maxAccounts).toBe(DEFAULT_MAX_ACCOUNTS);
    expect(parsePlayConfig({ output: { maxAccounts: 12.9 } }).output.maxAccounts).toBe(12);
  });

  it("clamps people per account", () => {
    expect(parsePlayConfig({ enrichment: { peoplePerAccount: 500 } }).enrichment.peoplePerAccount).toBe(
      MAX_PEOPLE_PER_ACCOUNT
    );
    expect(parsePlayConfig({ enrichment: { peoplePerAccount: -3 } }).enrichment.peoplePerAccount).toBe(0);
  });

  it("will not reveal contact details for people it never fetches", () => {
    // Paying for reveals on zero people is money for nothing, and asking for personal data the
    // play has no use for is worse than that.
    const c = parsePlayConfig({ enrichment: { peoplePerAccount: 0, revealEmails: true, revealPhones: true } });
    expect(c.enrichment).toMatchObject({ peoplePerAccount: 0, revealEmails: false, revealPhones: false });
  });

  it("leaves phone reveal off unless it was asked for", () => {
    expect(parsePlayConfig({}).enrichment.revealPhones).toBe(false);
    expect(parsePlayConfig({ enrichment: { revealPhones: true } }).enrichment.revealPhones).toBe(true);
  });

  it("does not let a play widen its own targeting by omission", () => {
    expect(parsePlayConfig({ people: { titles: ["VP Sales"] } }).people.includeSimilarTitles).toBe(false);
  });

  it("drops blanks and duplicates from every list", () => {
    const c = parsePlayConfig({
      company: { countries: ["United Kingdom", "  ", "United Kingdom", 7] },
      seedDealIds: ["12345", "", "12345"],
    });
    expect(c.company.countries).toEqual(["United Kingdom"]);
    expect(c.seedDealIds).toEqual(["12345"]);
  });

  it("omits an empty filter rather than sending the provider an empty list", () => {
    // `industries: []` and "no industry filter" are different requests to a provider.
    const c = parsePlayConfig({ company: { industries: [], countries: ["France"] } });
    expect(c.company).toEqual({ countries: ["France"] });
    expect("industries" in c.company).toBe(false);
  });

  it("keeps the derived evidence and discards anything that is not a term", () => {
    const terms = [{ field: "country", value: "United Kingdom", seeds: 3, stated: 3, share: 1 }];
    const c = parsePlayConfig({ terms: [...terms, null, "nope", { field: "country" }] });
    expect(c.terms).toEqual(terms);
  });

  it("round-trips a config it produced itself", () => {
    const once = parsePlayConfig({
      origin: "lookalike",
      seedDealIds: ["1"],
      company: { countries: ["United Kingdom"], employeeRanges: ["1001,5000"] },
      people: { titles: ["VP Sales"] },
      suppression: { suppressRecentLossDays: 180, ambiguousMatchPolicy: "suppress" },
      enrichment: { peoplePerAccount: 3, revealPhones: true },
      output: { maxAccounts: 50, columns: ["accountName"] },
    });
    expect(parsePlayConfig(once)).toEqual(once);
  });
});

describe("naming the billable steps", () => {
  it("lists what a run would actually be charged for", () => {
    expect(billableSteps({ enrichCompanies: true, peoplePerAccount: 2, revealEmails: true, revealPhones: false })).toEqual(
      ["Company detail", "Up to 2 people", "Work email"]
    );
  });

  it("says nothing is billable when nothing is", () => {
    // An account list with no enrichment is free, and the screen should be able to say so.
    expect(
      billableSteps({ enrichCompanies: false, peoplePerAccount: 0, revealEmails: false, revealPhones: false })
    ).toEqual([]);
  });

  it("lists no reveal when no people are fetched, whatever the flags say", () => {
    // The screen must not tell a reader they are paying for emails on zero people.
    expect(
      billableSteps({ enrichCompanies: true, peoplePerAccount: 0, revealEmails: true, revealPhones: true })
    ).toEqual(["Company detail"]);
  });

  it("counts one person as a person", () => {
    expect(
      billableSteps({ enrichCompanies: false, peoplePerAccount: 1, revealEmails: false, revealPhones: false })
    ).toEqual(["Up to 1 person"]);
  });
});

describe("parseTitles", () => {
  it("splits on commas and newlines, trims, and drops blanks and duplicates", () => {
    expect(parseTitles(" Sales Director, Account Executive ,,\nSales Director\n ")).toEqual(["Sales Director", "Account Executive"]);
  });

  it("returns undefined for an empty field so the config default applies", () => {
    expect(parseTitles("  , \n ")).toBeUndefined();
  });
});
