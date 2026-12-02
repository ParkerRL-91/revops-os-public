/**
 * CSV import for GTM lists: parse, map headers, and validate every row before
 * anything is saved. Pure, so the preview the user sees is exactly what a test can check.
 */
import { accountIdentity, normalizeEmail } from "../matching/normalize";

export interface CsvRow {
  /** The file line the row starts on (1-based), so errors point at the right line. */
  line: number;
  cells: string[];
}

/**
 * RFC 4180: quoted fields, doubled quotes, commas and newlines inside quotes, CRLF or LF.
 * Blank rows are skipped but never renumber the rows after them.
 */
export function parseCsvRows(text: string): CsvRow[] {
  const rows: CsvRow[] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let line = 1;
  let rowStart = 1;
  const src = text.replace(/^﻿/, "");
  const endRow = () => {
    row.push(field);
    if (row.some((c) => c.trim() !== "")) rows.push({ line: rowStart, cells: row });
    row = [];
    field = "";
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else {
        if (ch === "\n") line++;
        field += ch;
      }
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      endRow();
      line++;
      rowStart = line;
    } else field += ch;
  }
  if (field !== "" || row.length > 0) endRow();
  return rows;
}

export function parseCsv(text: string): string[][] {
  return parseCsvRows(text).map((r) => r.cells);
}

const HEADER_ALIASES: Record<string, string> = {
  name: "name",
  company: "name",
  "company name": "name",
  account: "name",
  organisation: "name",
  organization: "name",
  domain: "domain",
  "company domain": "domain",
  website: "website",
  url: "website",
  country: "country",
  email: "email",
  "email address": "email",
  "work email": "email",
};

function headerMap(header: string[]): Record<string, number> {
  const map: Record<string, number> = {};
  header.forEach((h, i) => {
    const key = HEADER_ALIASES[h.trim().toLowerCase()];
    if (key && map[key] === undefined) map[key] = i;
  });
  return map;
}

export interface AccountImportRow {
  line: number;
  name: string | null;
  domain: string | null;
  country: string | null;
  /** The dedupe key a member would get; null when the row is rejected. */
  entityKey: string | null;
  error: string | null;
}

export interface PersonImportRow {
  line: number;
  email: string | null;
  error: string | null;
}

export type ImportPreview<T> = { rows: T[]; accepted: number; rejected: number; headerError: string | null };

/** Validates an account CSV: each row needs a company name or a domain/website. */
export function previewAccountCsv(text: string): ImportPreview<AccountImportRow> {
  const all = parseCsvRows(text);
  if (all.length === 0) return { rows: [], accepted: 0, rejected: 0, headerError: "The file is empty." };
  const map = headerMap(all[0].cells);
  if (map.name === undefined && map.domain === undefined && map.website === undefined) {
    return { rows: [], accepted: 0, rejected: 0, headerError: "No company name, domain or website column was found in the header row." };
  }
  const seen = new Set<string>();
  const rows = all.slice(1).map(({ line, cells }): AccountImportRow => {
    const get = (k: string) => (map[k] === undefined ? null : cells[map[k]]?.trim() || null);
    const name = get("name");
    const rawDomain = get("domain") ?? get("website");
    const country = get("country");
    const base = { line, name, domain: rawDomain, country };
    if (!name && !rawDomain) return { ...base, entityKey: null, error: "Needs a company name or a domain." };
    const identity = accountIdentity({
      name: name ?? "",
      domain: rawDomain,
      countryCode: country && /^[A-Za-z]{2}$/.test(country) ? country : undefined,
    });
    if (rawDomain && !identity.domainKey && !name) return { ...base, entityKey: null, error: `"${rawDomain}" is not a usable domain.` };
    if (seen.has(identity.entityKey)) return { ...base, entityKey: null, error: "Duplicate of an earlier row in this file." };
    seen.add(identity.entityKey);
    return { ...base, domain: identity.domainKey ?? rawDomain, entityKey: identity.entityKey, error: null };
  });
  const accepted = rows.filter((r) => !r.error).length;
  return { rows, accepted, rejected: rows.length - accepted, headerError: null };
}

/**
 * Validates a people CSV. Only the email is used: a person member must be an existing HubSpot
 * contact, matched by email when the import is committed.
 */
export function previewPeopleCsv(text: string): ImportPreview<PersonImportRow> {
  const all = parseCsvRows(text);
  if (all.length === 0) return { rows: [], accepted: 0, rejected: 0, headerError: "The file is empty." };
  const map = headerMap(all[0].cells);
  if (map.email === undefined) return { rows: [], accepted: 0, rejected: 0, headerError: "No email column was found in the header row." };
  const seen = new Set<string>();
  const rows = all.slice(1).map(({ line, cells }): PersonImportRow => {
    const raw = cells[map.email]?.trim() || null;
    if (!raw) return { line, email: null, error: "No email." };
    const email = normalizeEmail(raw);
    if (!email) return { line, email: raw, error: `"${raw}" is not a valid email address.` };
    if (seen.has(email)) return { line, email, error: "Duplicate of an earlier row in this file." };
    seen.add(email);
    return { line, email, error: null };
  });
  const accepted = rows.filter((r) => !r.error).length;
  return { rows, accepted, rejected: rows.length - accepted, headerError: null };
}
