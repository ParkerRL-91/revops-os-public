/**
 * Identity is the foundation of the GTM workspace: suppression, dedupe and attribution all
 * compare these strings. The cases that matter are the common ones: companies sharing co.uk or
 * com.au, the same company arriving from two providers with different spellings.
 */
import { describe, expect, it } from "vitest";
import {
  accountIdentity,
  emailDomainKey,
  isSharedDomain,
  normalizeDomain,
  normalizeEmail,
  normalizeName,
  personKey,
  registrableDomain,
} from "./normalize";

describe("normalizeDomain", () => {
  it("reduces every spelling of one host to the same string", () => {
    for (const input of [
      "acme.com",
      "ACME.com",
      "  acme.com  ",
      "www.acme.com",
      "https://acme.com",
      "http://www.ACME.com/careers?utm=x",
      "https://acme.com:8443/path",
      "acme.com.",
      "https://user:pw@acme.com/",
    ]) {
      expect(normalizeDomain(input), input).toBe("acme.com");
    }
  });

  it("takes the domain out of an email address, which lands in website fields often enough", () => {
    expect(normalizeDomain("jo@acme.example")).toBe("acme.example");
  });

  it("punycodes an internationalised name so both spellings compare equal", () => {
    const unicode = normalizeDomain("https://müller-gruppe.de");
    expect(unicode).toMatch(/^xn--/);
    expect(normalizeDomain(unicode)).toBe(unicode);
    expect(normalizeDomain("MÜLLER-GRUPPE.de")).toBe(unicode);
  });

  it("returns null for things that are not domains", () => {
    for (const input of ["", "   ", "localhost", "acme", "192.168.0.1", "not a domain", null, undefined, 42]) {
      expect(normalizeDomain(input), String(input)).toBeNull();
    }
  });
});

describe("registrableDomain", () => {
  it("keeps companies under a multi-part suffix apart", () => {
    // co.uk is a public suffix, so each company owns its own registrable domain.
    expect(registrableDomain("https://www.acme.co.uk/about")).toBe("acme.co.uk");
    expect(registrableDomain("globex.co.uk")).toBe("globex.co.uk");
    expect(registrableDomain("acme.co.uk")).not.toBe(registrableDomain("globex.co.uk"));
  });

  it("strips subdomains down to the owning organization", () => {
    expect(registrableDomain("mail.globex.co.uk")).toBe("globex.co.uk");
    expect(registrableDomain("careers.acme.com")).toBe("acme.com");
    expect(registrableDomain("a.b.c.acme.co.uk")).toBe("acme.co.uk");
  });

  it("handles the multi-part suffixes of common markets", () => {
    expect(registrableDomain("example.ac.uk")).toBe("example.ac.uk");
    expect(registrableDomain("www.initech.org.uk")).toBe("initech.org.uk");
    expect(registrableDomain("umbrella.co.za")).toBe("umbrella.co.za");
    expect(registrableDomain("www.hooli.co.jp")).toBe("hooli.co.jp");
    expect(registrableDomain("stark.org.au")).toBe("stark.org.au");
    expect(registrableDomain("wayne.co.il")).toBe("wayne.co.il");
    expect(registrableDomain("agency.gov.ie")).toBe("agency.gov.ie");
  });

  it("handles ordinary two-part domains", () => {
    expect(registrableDomain("example.com")).toBe("example.com");
    expect(registrableDomain("globex.de")).toBe("globex.de");
  });

  it("returns the suffix itself rather than throwing when a bare suffix is given", () => {
    expect(registrableDomain("co.uk")).toBe("co.uk");
  });
});

describe("isSharedDomain", () => {
  it("knows free mail and site builders", () => {
    expect(isSharedDomain("gmail.com")).toBe(true);
    expect(isSharedDomain("wixsite.com")).toBe(true);
    expect(isSharedDomain("acme.co.uk")).toBe(false);
    expect(isSharedDomain(null)).toBe(false);
  });

  it("accepts an org's own additions, which is how a bad merge gets fixed without a deploy", () => {
    expect(isSharedDomain("sharedhost.example", ["SharedHost.example"])).toBe(true);
  });
});

describe("normalizeName", () => {
  it("folds accents, punctuation and case", () => {
    expect(normalizeName("O'Reilly's Hardware and Sons")).toBe("oreillys-hardware-and-sons");
    expect(normalizeName("Société Générale–Énergie")).toBe("societe-generale-energie");
    expect(normalizeName("  ACME   Labs  ")).toBe("acme-labs");
  });

  it("treats & and 'and' as the same word", () => {
    expect(normalizeName("Smith's & Jones's")).toBe(normalizeName("Smiths and Joness"));
  });

  it("drops one trailing legal form, longest match first", () => {
    expect(normalizeName("Acme Ltd")).toBe("acme");
    expect(normalizeName("Acme Pty Ltd")).toBe("acme");
    expect(normalizeName("Acme GmbH")).toBe("acme");
    expect(normalizeName("Acme, Inc.")).toBe("acme");
  });

  it("keeps the words that ARE the organization's identity", () => {
    // Stripping these would merge genuinely different organizations.
    expect(normalizeName("Acme Holdings Group Ltd")).toBe("acme-holdings-group");
    expect(normalizeName("Globex Institute")).toBe("globex-institute");
  });

  it("never empties a name that is only a legal form", () => {
    expect(normalizeName("Ltd")).toBe("ltd");
  });

  it("returns empty string for nothing usable", () => {
    for (const input of ["", "   ", "!!!", null, undefined, 7]) {
      expect(normalizeName(input), String(input)).toBe("");
    }
  });
});

describe("accountIdentity", () => {
  it("keys on the registrable domain in the normal case", () => {
    const id = accountIdentity({ website: "https://www.example.com/", name: "Example Inc." });
    expect(id).toMatchObject({ entityKey: "d:example.com", domainKey: "example.com", rule: "domain" });
    expect(id.reviewRequired).toBe(false);
  });

  it("gives the same key however the company is spelled, which is what makes dedupe work", () => {
    const a = accountIdentity({ domain: "ACME.com", name: "Acme Corporation" });
    const b = accountIdentity({ website: "https://www.acme.com/about", name: "ACME, Inc." });
    expect(a.entityKey).toBe(b.entityKey);
  });

  it("separates two companies under one suffix, because each owns its own registrable domain", () => {
    const acme = accountIdentity({ domain: "acme.co.uk", name: "Acme Ltd" });
    const globex = accountIdentity({ domain: "globex.co.uk", name: "Globex Ltd" });
    expect(acme.entityKey).not.toBe(globex.entityKey);
    expect(acme.rule).toBe("domain");
  });

  it("falls back to domain+name on a shared host, so two tenants stay two accounts", () => {
    const a = accountIdentity({ domain: "gmail.com", name: "Smith Consulting" });
    const b = accountIdentity({ domain: "gmail.com", name: "Riverside Analytics" });
    expect(a.rule).toBe("domain_and_name");
    expect(a.entityKey).not.toBe(b.entityKey);
    expect(a.domainIsShared).toBe(true);
  });

  it("uses name and country when there is no domain at all", () => {
    const id = accountIdentity({ name: "Initech SARL", countryCode: "FR" });
    expect(id).toMatchObject({ entityKey: "n:initech|c:fr", rule: "name_and_country" });
  });

  it("distinguishes same-named companies in different countries", () => {
    const a = accountIdentity({ name: "Northwind Traders", countryCode: "US" });
    const b = accountIdentity({ name: "Northwind Traders", countryCode: "AU" });
    expect(a.entityKey).not.toBe(b.entityKey);
  });

  it("marks a provider-id-only identity for review, never to be auto-suppressed by name", () => {
    const id = accountIdentity({ provider: "apollo", providerId: "5f3a9" });
    expect(id).toMatchObject({ entityKey: "p:apollo:5f3a9", rule: "provider", reviewRequired: true });
  });

  it("prefers an explicit domain over the website field", () => {
    const id = accountIdentity({ domain: "acme.com", website: "https://marketing-site.wixsite.com/acme" });
    expect(id.entityKey).toBe("d:acme.com");
  });
});

describe("personKey", () => {
  it("prefers email, the only globally stable handle", () => {
    expect(personKey({ email: "Jane.Doe@ACME.example", providerId: "x" })).toBe("e:jane.doe@acme.example");
  });

  it("falls back to the provider id, then to name and title", () => {
    expect(personKey({ provider: "apollo", providerId: "p_1" })).toBe("p:apollo:p_1");
    expect(personKey({ name: "Jane Doe", title: "Head of Revenue Operations" })).toBe("n:jane-doe|t:head-of-revenue-operations");
  });

  it("does not strip dots from the local part, which would change who the person is", () => {
    expect(personKey({ email: "jane.doe@acme.example" })).not.toBe(personKey({ email: "janedoe@acme.example" }));
  });
});

describe("normalizeEmail / emailDomainKey", () => {
  it("accepts an address and rejects a non-address", () => {
    expect(normalizeEmail("  Jo@Acme.EXAMPLE ")).toBe("jo@acme.example");
    for (const bad of ["", "jo", "jo@", "@acme.example", "jo@acme", null, 5]) {
      expect(normalizeEmail(bad), String(bad)).toBeNull();
    }
  });

  it("bridges a contact's email to its account's domain", () => {
    expect(emailDomainKey("jane.doe@mail.acme.co.uk")).toBe("acme.co.uk");
    expect(emailDomainKey("not-an-email")).toBeNull();
  });
});
