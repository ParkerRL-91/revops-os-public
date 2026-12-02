/**
 * The pure core of monitoring: what counts as a change, and what may be stored.
 * No I/O here, so every decision the engine makes about a member is unit-testable.
 */
import type { ProviderPerson } from "../providers/types";
import { normalizeDomain, normalizeName, registrableDomain } from "../matching/normalize";

/**
 * Country codes whose residents found through Apollo are never stored: the UK,
 * the EEA and Switzerland. An unknown country is treated the same way, because storing someone
 * on a guess is the failure this rule exists to prevent.
 */
const NON_STORABLE = new Set([
  "GB", "UK", "CH", "IS", "LI", "NO",
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT",
  "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
]);

export function isStorableCountry(countryCode: string | null | undefined): boolean {
  if (!countryCode) return false;
  return !NON_STORABLE.has(countryCode.trim().toUpperCase());
}

// ─── New people with target titles at an account (free) ──────────

export interface NewPeopleState {
  /** Provider ids of storable people seen with a target title. */
  seen: string[];
  /** How many non-storable people with a target title were present; only the count is kept. */
  hidden: number;
}

export interface StorablePerson {
  providerId: string;
  name: string;
  title: string | null;
  countryCode: string;
  linkedinUrl: string | null;
}

export interface NewPeopleDiff {
  state: NewPeopleState;
  baseline: boolean;
  newPeople: StorablePerson[];
  /** Increase in non-storable people since last time (an account-level signal, no personal data). */
  hiddenIncrease: number;
}

export function diffNewPeople(prev: NewPeopleState | null, found: ProviderPerson[]): NewPeopleDiff {
  const storable: StorablePerson[] = [];
  let hidden = 0;
  const ids = new Set<string>();
  for (const p of found) {
    if (!p.providerId || ids.has(p.providerId)) continue;
    ids.add(p.providerId);
    if (isStorableCountry(p.countryCode)) {
      storable.push({
        providerId: p.providerId,
        name: p.fullName ?? ([p.firstName, p.lastName].filter(Boolean).join(" ") || "Unnamed person"),
        title: p.title,
        countryCode: p.countryCode!.toUpperCase(),
        linkedinUrl: p.linkedinUrl,
      });
    } else hidden++;
  }
  const state = { seen: storable.map((p) => p.providerId).sort(), hidden };
  if (!prev) return { state, baseline: true, newPeople: [], hiddenIncrease: 0 };
  const before = new Set(prev.seen);
  return {
    state,
    baseline: false,
    newPeople: storable.filter((p) => !before.has(p.providerId)),
    hiddenIncrease: Math.max(0, hidden - prev.hidden),
  };
}

// ─── Employer or title changes for a HubSpot contact (paid) ───────

export interface JobState {
  employerDomain: string | null;
  employerName: string | null;
  title: string | null;
}

export type JobChange =
  | { kind: "moved"; from: JobState; to: JobState }
  | { kind: "title_changed"; from: JobState; to: JobState }
  | null;

export function jobStateOf(p: ProviderPerson): JobState {
  return {
    employerDomain: registrableDomain(p.companyDomain) ?? normalizeDomain(p.companyDomain),
    employerName: p.companyName,
    title: p.title,
  };
}

function sameEmployer(a: JobState, b: JobState): boolean {
  if (a.employerDomain && b.employerDomain) return a.employerDomain === b.employerDomain;
  if (a.employerName && b.employerName) return normalizeName(a.employerName) === normalizeName(b.employerName);
  // Not enough to say they moved; never claim a move on missing data.
  return true;
}

const normTitle = (t: string | null) => (t ?? "").toLowerCase().replace(/\s+/g, " ").trim();

export function diffJob(prev: JobState | null, now: JobState): { state: JobState; baseline: boolean; change: JobChange } {
  if (!prev) return { state: now, baseline: true, change: null };
  if (!sameEmployer(prev, now)) return { state: now, baseline: false, change: { kind: "moved", from: prev, to: now } };
  if (normTitle(prev.title) && normTitle(now.title) && normTitle(prev.title) !== normTitle(now.title)) {
    return { state: now, baseline: false, change: { kind: "title_changed", from: prev, to: now } };
  }
  return { state: now, baseline: false, change: null };
}

/** Checks per month for a cadence, for estimates (a month averages 4.35 weeks). */
export function checksPerMonth(cadence: string): number {
  return cadence === "weekly" ? 4.35 : 1;
}

export function nextCheckAfter(from: Date, cadence: string): Date {
  const d = new Date(from);
  if (cadence === "weekly") d.setUTCDate(d.getUTCDate() + 7);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d;
}
