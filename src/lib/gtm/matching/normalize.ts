/**
 * Identity for GTM accounts and people.
 *
 * Every join, suppression check and attribution hop in the GTM workspace goes through these
 * functions, so they are pure, dependency-free and heavily tested. Nothing here touches the
 * database or the network.
 *
 * The problem they solve: a company arrives from a provider with a messy website string and a
 * messy name, and has to be recognized as the same organization we already hold — or kept apart
 * from a different organization that happens to share a domain.
 */

// ─── Public suffixes ─────────────────────────────────────────────
//
// A CURATED list, not the full Public Suffix List. It covers common business markets (UK,
// Ireland, EEA, US, Canada, Australia/NZ, Israel, Singapore, Hong Kong, India, Brazil, South
// Africa, Japan) and is deliberately small enough to read. An unlisted multi-part suffix degrades
// predictably: `registrableDomain("x.co.zz")` returns "co.zz" instead of "x.co.zz", which groups
// more aggressively than it should rather than less — so add to this list when a market is added.
//
// Listing a suffix such as `co.uk` is what keeps `acme.co.uk` and `globex.co.uk` DIFFERENT
// registrable domains, so they stay separate accounts without any special casing.
export const MULTI_PART_SUFFIXES: ReadonlySet<string> = new Set([
  // United Kingdom
  "co.uk", "org.uk", "me.uk", "ltd.uk", "plc.uk", "net.uk",
  "ac.uk", "gov.uk", "sch.uk", "mod.uk", "police.uk", "nic.uk", "nhs.uk",
  // Ireland
  "gov.ie",
  // Europe
  "co.at", "or.at", "ac.at",
  "com.de",
  "asso.fr", "gouv.fr",
  "edu.es", "gob.es",
  "edu.pl", "gov.pl",
  "com.pt", "gov.pt",
  "com.mt", "gov.mt", "edu.mt",
  "com.cy", "ac.cy", "gov.cy",
  "com.gr", "edu.gr", "gov.gr",
  "com.tr", "edu.tr", "gov.tr",
  // Nordics and Baltics
  "edu.ee", "gov.ee",
  // North America
  "fed.us", "k12.ca.us", "k12.ny.us", "k12.tx.us",
  "gc.ca", "qc.ca", "on.ca", "ab.ca", "bc.ca",
  // Australia and New Zealand
  "com.au", "net.au", "org.au", "edu.au", "gov.au", "asn.au", "id.au",
  "co.nz", "net.nz", "org.nz", "ac.nz", "govt.nz", "health.nz",
  // Middle East and Asia
  "co.il", "org.il", "ac.il", "gov.il", "net.il",
  "com.sg", "edu.sg", "gov.sg", "org.sg",
  "com.hk", "edu.hk", "gov.hk", "org.hk",
  "co.in", "org.in", "ac.in", "gov.in", "edu.in", "net.in",
  "co.jp", "ac.jp", "go.jp", "or.jp", "ne.jp",
  "com.cn", "edu.cn", "gov.cn", "org.cn",
  "co.kr", "or.kr", "ac.kr", "go.kr",
  // Latin America and Africa
  "com.br", "edu.br", "gov.br", "org.br",
  "com.mx", "edu.mx", "gob.mx",
  "co.za", "ac.za", "gov.za", "org.za",
]);

/**
 * Registrable domains that many unrelated organizations sit on, so the domain alone cannot be an
 * identity. Free mail, site builders, and hosts that front many separate buying entities.
 * Curated lists rot: an org can extend this through its own settings, which is the intended fix
 * the first time two real organizations are wrongly merged.
 */
export const SHARED_DOMAINS: ReadonlySet<string> = new Set([
  // Free mail
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com",
  "yahoo.com", "yahoo.co.uk", "aol.com", "icloud.com", "me.com", "mac.com",
  "protonmail.com", "proton.me", "gmx.com", "gmx.de", "web.de", "mail.com",
  "yandex.ru", "qq.com", "163.com", "126.com", "naver.com",
  // Hosted and shared institutional mail
  "onmicrosoft.com", "zohomail.com", "fastmail.com", "tutanota.com", "hey.com", "nhs.net",
  // Site builders and generic hosts
  "wixsite.com", "wordpress.com", "squarespace.com", "weebly.com", "blogspot.com",
  "github.io", "netlify.app", "vercel.app", "herokuapp.com", "sharepoint.com",
  // Link aggregators that sometimes land in a website field
  "linktr.ee", "bit.ly", "linkedin.com", "facebook.com", "twitter.com", "x.com",
]);

/** Legal-form suffixes dropped from a name before comparison. Order matters: longest first. */
const LEGAL_SUFFIXES: readonly string[] = [
  "incorporated", "corporation", "limited liability company", "limited company",
  "public limited company", "proprietary limited", "pty ltd", "pte ltd",
  "gmbh and co kg", "gmbh", "mbh", "ag", "kg", "ohg", "ug",
  "bv", "nv", "cv", "vof",
  "sarl", "sas", "sasu", "sa", "sprl", "scrl",
  "spa", "srl", "snc",
  "ab", "asa", "aps", "oy", "oyj", "as",
  "sp zoo", "sro", "kft", "zrt", "nyrt",
  "llc", "lllp", "llp", "lp", "plc", "inc", "ltd", "corp", "co", "pty", "pte",
];

// Deliberately NOT stripped: descriptive words such as "group", "holdings", "partners",
// "university", "institute". They are part of the organization's identity — "Acme Holdings" and
// "Acme Partners" can be different buyers.

// ─── Domains ─────────────────────────────────────────────────────

const HOST_RE = /^[a-z0-9.-]+$/;

/**
 * A bare, lowercased hostname from anything a provider or CRM might store: a URL, a host, with or
 * without scheme, `www.`, port, path, query, trailing dot, or surrounding whitespace. An
 * internationalised name is returned punycoded, so one spelling compares equal to the other.
 * Returns null when there is no usable host (an email address, an IP, a bare word, nonsense).
 */
export function normalizeDomain(input: unknown): string | null {
  if (typeof input !== "string") return null;
  let value = input.trim().toLowerCase();
  if (value === "") return null;

  // An email address in a website field is common enough to be worth handling.
  const at = value.lastIndexOf("@");
  if (at !== -1) value = value.slice(at + 1);

  let host: string;
  try {
    // The URL parser gives punycode, strips credentials, port, path and query for free.
    host = new URL(value.includes("://") ? value : `https://${value}`).hostname;
  } catch {
    return null;
  }

  host = host.replace(/\.+$/, "");
  if (host.startsWith("www.")) host = host.slice(4);
  if (host === "" || !host.includes(".") || !HOST_RE.test(host)) return null;
  // An IPv4 literal is not a domain.
  if (/^\d+(\.\d+)*$/.test(host)) return null;
  return host;
}

/**
 * The registrable domain (eTLD+1) of a host: what one organization actually owns.
 * `mail.acme.co.uk` -> `acme.co.uk`, `www.acme.com/jobs` -> `acme.com`.
 */
export function registrableDomain(input: unknown): string | null {
  const host = normalizeDomain(input);
  if (!host) return null;
  const parts = host.split(".");
  if (parts.length < 2) return null;

  const lastTwo = parts.slice(-2).join(".");
  if (MULTI_PART_SUFFIXES.has(lastTwo)) {
    return parts.length >= 3 ? parts.slice(-3).join(".") : lastTwo;
  }
  return lastTwo;
}

/** True when many unrelated organizations share this registrable domain. */
export function isSharedDomain(domain: string | null, extra?: Iterable<string>): boolean {
  if (!domain) return false;
  if (SHARED_DOMAINS.has(domain)) return true;
  if (extra) {
    for (const d of extra) {
      if (typeof d === "string" && d.trim().toLowerCase() === domain) return true;
    }
  }
  return false;
}

// ─── Names ───────────────────────────────────────────────────────

/**
 * A name reduced to its comparable core: accents folded, punctuation dropped, legal form removed,
 * whitespace collapsed to single hyphens. "O'Reilly & Sons Holdings Ltd" ->
 * "oreilly-and-sons-holdings".
 */
export function normalizeName(input: unknown): string {
  if (typeof input !== "string") return "";
  let value = input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // combining accents
    .toLowerCase()
    .replace(/&/g, " and ")
    // Apostrophes are DROPPED, not treated as separators: possessive and Irish names are common,
    // and "O'Reilly" must normalize to "oreilly" rather than splitting into "o reilly".
    .replace(/['‘’ʼ`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (value === "") return "";

  // Strip one trailing legal suffix. Longest match wins, so "pty ltd" beats "ltd".
  for (const suffix of [...LEGAL_SUFFIXES].sort((a, b) => b.length - a.length)) {
    if (value === suffix) break; // the name IS the suffix; keep it rather than emptying it
    if (value.endsWith(` ${suffix}`)) {
      value = value.slice(0, -(suffix.length + 1)).trim();
      break;
    }
  }
  return value.replace(/\s+/g, "-");
}

// ─── Entity identity ─────────────────────────────────────────────

export type EntityKeyRule = "domain" | "domain_and_name" | "name_and_country" | "provider";

export interface AccountIdentityInput {
  domain?: unknown;
  website?: unknown;
  name?: unknown;
  countryCode?: unknown;
  // Nullable because that is how adapters produce them; `?? ""` below already handles both.
  provider?: string | null;
  providerId?: string | null;
  /** Extra shared domains from org settings, merged over the built-in set. */
  sharedDomains?: Iterable<string>;
}

export interface AccountIdentity {
  /** Stored on gtm_accounts.entity_key, unique per org. */
  entityKey: string;
  domainKey: string | null;
  nameKey: string;
  domainIsShared: boolean;
  rule: EntityKeyRule;
  /** True when identity rests only on a provider id: never auto-suppress these by name. */
  reviewRequired: boolean;
}

/**
 * The identity of an external company, as one string plus the parts that produced it.
 *
 * Four rules, in order. Keying on the provider id alone would make the same company from two
 * providers two permanent rows; keying on the raw domain alone would merge every organization
 * that shares a host.
 */
export function accountIdentity(input: AccountIdentityInput): AccountIdentity {
  const domainKey = registrableDomain(input.domain) ?? registrableDomain(input.website);
  const nameKey = normalizeName(input.name);
  const domainIsShared = isSharedDomain(domainKey, input.sharedDomains);
  const country = typeof input.countryCode === "string" ? input.countryCode.trim().toLowerCase() : "";

  if (domainKey && !domainIsShared) {
    return { entityKey: `d:${domainKey}`, domainKey, nameKey, domainIsShared, rule: "domain", reviewRequired: false };
  }
  if (domainKey && nameKey) {
    // Shared host: the name is part of the identity, so two tenants stay two accounts.
    return {
      entityKey: `d:${domainKey}|n:${nameKey}`,
      domainKey,
      nameKey,
      domainIsShared,
      rule: "domain_and_name",
      reviewRequired: false,
    };
  }
  if (nameKey) {
    return {
      entityKey: `n:${nameKey}|c:${country}`,
      domainKey,
      nameKey,
      domainIsShared,
      rule: "name_and_country",
      reviewRequired: false,
    };
  }
  const provider = (input.provider ?? "unknown").trim().toLowerCase();
  const providerId = (input.providerId ?? "").trim();
  return {
    entityKey: `p:${provider}:${providerId}`,
    domainKey,
    nameKey,
    domainIsShared,
    rule: "provider",
    reviewRequired: true,
  };
}

export interface PersonIdentityInput {
  email?: unknown;
  provider?: string;
  providerId?: string;
  name?: unknown;
  title?: unknown;
}

/** Email when we have one (the only globally stable handle), else the provider id, else name+title. */
export function personKey(input: PersonIdentityInput): string {
  const email = normalizeEmail(input.email);
  if (email) return `e:${email}`;
  const providerId = (input.providerId ?? "").trim();
  if (providerId) return `p:${(input.provider ?? "unknown").trim().toLowerCase()}:${providerId}`;
  return `n:${normalizeName(input.name)}|t:${normalizeName(input.title)}`;
}

/** Lowercased and trimmed; null when it is not an address. No dot-stripping: it changes identity. */
export function normalizeEmail(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const value = input.trim().toLowerCase();
  if (value === "" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return null;
  return value;
}

/** The domain half of an email, as a registrable domain — the bridge to account identity. */
export function emailDomainKey(input: unknown): string | null {
  const email = normalizeEmail(input);
  return email ? registrableDomain(email.slice(email.lastIndexOf("@") + 1)) : null;
}
