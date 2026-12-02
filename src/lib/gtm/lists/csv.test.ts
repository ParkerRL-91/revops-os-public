import { describe, expect, it } from "vitest";
import { parseCsv, previewAccountCsv, previewPeopleCsv } from "./csv";

describe("parseCsv", () => {
  it("handles quotes, embedded commas and newlines, doubled quotes, CRLF and a BOM", () => {
    const text = '﻿name,domain\r\n"O\'Reilly & Sons, Ltd",umbrella.co.uk\r\n"Said ""hi""\nthere",x.example\n';
    expect(parseCsv(text)).toEqual([
      ["name", "domain"],
      ["O'Reilly & Sons, Ltd", "umbrella.co.uk"],
      ['Said "hi"\nthere', "x.example"],
    ]);
  });

  it("numbers rows by the file line they start on, across blank lines and quoted newlines", async () => {
    const { parseCsvRows } = await import("./csv");
    expect(parseCsvRows('h\n\n"a\nb"\nc\n').map((r) => r.line)).toEqual([1, 3, 5]);
  });

  it("drops blank lines", () => {
    expect(parseCsv("a,b\n\n1,2\n,\n")).toEqual([["a", "b"], ["1", "2"]]);
  });
});

describe("previewAccountCsv", () => {
  it("accepts rows with a name or a domain and lists every rejected row with its reason", () => {
    const p = previewAccountCsv(
      "Company,Website,Country\nAcme Corp,https://www.acme.example/en,NL\n,,\nNo Domain Co,,US\n,https://www.acme.example,NL\n,not a domain,\n"
    );
    expect(p.headerError).toBeNull();
    expect(p.accepted).toBe(2);
    expect(p.rejected).toBe(2);
    expect(p.rows.find((r) => r.line === 2)).toMatchObject({ domain: "acme.example", error: null });
    // Line 3 is blank and skipped; the rows after it keep their real file line numbers.
    expect(p.rows.map((r) => r.line)).toEqual([2, 4, 5, 6]);
    expect(p.rows.find((r) => r.line === 5)?.error).toMatch(/Duplicate/);
    expect(p.rows.find((r) => r.line === 6)?.error).toMatch(/not a usable domain/);
  });

  it("explains a header it cannot use instead of importing nothing silently", () => {
    expect(previewAccountCsv("foo,bar\n1,2").headerError).toMatch(/No company name, domain or website column/);
    expect(previewAccountCsv("").headerError).toMatch(/empty/);
  });
});

describe("previewPeopleCsv", () => {
  it("validates emails and rejects duplicates and malformed addresses with reasons", () => {
    const p = previewPeopleCsv("First,Email\nA,Sales.Director@Example.org\nB,sales.director@example.org\nC,not-an-email\nD,\n");
    expect(p.accepted).toBe(1);
    expect(p.rows.map((r) => r.error)).toEqual([null, "Duplicate of an earlier row in this file.", '"not-an-email" is not a valid email address.', "No email."]);
    expect(p.rows[0].email).toBe("sales.director@example.org");
  });

  it("needs an email column", () => {
    expect(previewPeopleCsv("name\nX").headerError).toMatch(/No email column/);
  });
});
