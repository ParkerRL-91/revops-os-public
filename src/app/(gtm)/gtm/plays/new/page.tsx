"use client";

import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Sparkles } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatCount } from "@/lib/format";
import { WonDealPicker } from "@/components/gtm/won-deal-picker";
import {
  DEFAULT_ENRICHMENT,
  DEFAULT_MAX_ACCOUNTS,
  MAX_ACCOUNTS_CEILING,
  MAX_PEOPLE_PER_ACCOUNT,
  billableSteps,
  parseTitles,
  type EnrichmentPlan,
} from "@/lib/gtm/plays/config";
import { DEFAULT_SUPPRESSION_POLICY, type SuppressionPolicy } from "@/lib/gtm/suppression";

interface SeedTerm {
  field: string;
  value: string;
  seeds: number;
  stated: number;
  share: number;
}

interface DerivedProfile {
  seedCount: number;
  companies: { hubspotId: string; name: string | null }[];
  company: Record<string, unknown>;
  people: { titles?: string[] };
  terms: SeedTerm[];
  notes: string[];
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const FIELD_LABELS: Record<string, string> = {
  industry: "Industry",
  country: "Country",
  employeeRange: "Company size",
  personaTitle: "Persona",
};

const INPUT =
  "mt-1 w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/40";

/** A labeled checkbox that reads as a sentence, because a policy nobody reads is not a policy. */
function Toggle({
  id,
  checked,
  onChange,
  label,
  hint,
  disabled = false,
}: {
  id: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-start gap-2">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 rounded border-border text-accent focus:ring-accent/40 disabled:cursor-not-allowed disabled:opacity-50"
      />
      <div className="min-w-0">
        <label htmlFor={id} className={disabled ? "text-sm text-foreground-muted" : "text-sm text-foreground"}>
          {label}
        </label>
        {hint && <p className="text-xs text-foreground-secondary">{hint}</p>}
      </div>
    </div>
  );
}

export default function NewPlayPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [lawfulBasisNote, setLawfulBasisNote] = useState("");
  const [seedInput, setSeedInput] = useState("");
  const selectedSeedIds = useMemo(
    () => new Set(seedInput.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)),
    [seedInput]
  );
  const toggleSeed = useCallback((id: string) => {
    setSeedInput((current) => {
      const ids = current.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
      const next = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
      return next.join(", ");
    });
  }, []);
  const [dealIds, setDealIds] = useState<string[]>([]);
  const [profile, setProfile] = useState<DerivedProfile | null>(null);
  const [suppression, setSuppression] = useState<SuppressionPolicy>({ ...DEFAULT_SUPPRESSION_POLICY });
  const [enrichment, setEnrichment] = useState<EnrichmentPlan>({ ...DEFAULT_ENRICHMENT });
  const [maxAccounts, setMaxAccounts] = useState(DEFAULT_MAX_ACCOUNTS);
  // Entered by hand: RevOps OS cannot derive personas until association labels are synced.
  // Prefilled from the profile when it does suggest titles.
  const [titlesInput, setTitlesInput] = useState("");
  const [deriving, setDeriving] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setPolicy = <K extends keyof SuppressionPolicy>(key: K, value: SuppressionPolicy[K]) =>
    setSuppression((p) => ({ ...p, [key]: value }));
  const setPlan = <K extends keyof EnrichmentPlan>(key: K, value: EnrichmentPlan[K]) =>
    setEnrichment((p) => ({ ...p, [key]: value }));

  const derive = useCallback(async () => {
    const ids = seedInput.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    if (ids.length === 0) {
      setError("Add at least one won deal to derive a profile from.");
      return;
    }
    setDeriving(true);
    setError(null);
    // Frozen here rather than re-split at save time: the box can be edited after deriving,
    // and the record must say which deals the profile actually came from.
    setDealIds(ids);
    try {
      const res = await fetch("/api/gtm/plays/derive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dealIds: ids }),
      });
      const body: unknown = await res.json().catch(() => undefined);
      if (!res.ok) {
        setError(isObject(body) && typeof body.error === "string" ? body.error : `Could not derive a profile (HTTP ${res.status})`);
        return;
      }
      if (!isObject(body) || !Array.isArray(body.terms)) {
        setError("The derived profile was not understood");
        return;
      }
      const derived = body as unknown as DerivedProfile;
      setProfile(derived);
      if (derived.people?.titles?.length) setTitlesInput(derived.people.titles.join(", "));
    } catch {
      setError("Could not reach the server. Nothing was changed.");
    } finally {
      setDeriving(false);
    }
  }, [seedInput]);

  const save = useCallback(async () => {
    if (!profile) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/gtm/plays", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          lawfulBasisNote: lawfulBasisNote.trim() || null,
          config: {
            origin: "lookalike",
            // The deals the reader named, and the companies they actually resolved to. Both,
            // because a deal that was deleted in HubSpot still explains where this play came
            // from, and the company ids are what a later run suppresses against.
            seedDealIds: dealIds,
            seedCompanyIds: profile.companies.map((c) => c.hubspotId),
            company: profile.company,
            people: { ...profile.people, titles: parseTitles(titlesInput) },
            suppression,
            enrichment,
            output: { maxAccounts },
            // Frozen with the play: the evidence for every filter, so the play can still
            // explain itself after the seeds have changed in HubSpot.
            terms: profile.terms,
          },
        }),
      });
      const body: unknown = await res.json().catch(() => undefined);
      if (!res.ok) {
        setError(isObject(body) && typeof body.error === "string" ? body.error : `Could not save the play (HTTP ${res.status})`);
        return;
      }
      router.push("/gtm/plays");
    } catch {
      setError("Could not reach the server. The play was not saved.");
    } finally {
      setSaving(false);
    }
  }, [profile, dealIds, name, lawfulBasisNote, suppression, enrichment, maxAccounts, titlesInput, router]);

  const steps = billableSteps(enrichment);

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">New play</h1>
        <p className="mt-1 text-sm text-foreground-secondary">
          Start from deals you have already won. The profile is derived from what they have in
          common, and you edit it before anything runs.
        </p>
      </div>

      {error && (
        <p className="rounded border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger" role="alert">
          {error}
        </p>
      )}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">1. Audience — seed deals</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div>
            <p className="mb-1 text-sm font-medium text-foreground">Pick the won deals to learn from</p>
            <WonDealPicker selectedIds={selectedSeedIds} onToggle={toggleSeed} />
          </div>
          <div>
            <Label htmlFor="seeds">HubSpot deal IDs of deals you won</Label>
            <Input
              id="seeds"
              value={seedInput}
              onChange={(e) => setSeedInput(e.target.value)}
              placeholder="e.g. 12345, 23456, 34567"
              className="mt-1"
            />
            <p className="mt-1 text-xs text-foreground-secondary">
              Filled in by the picker above; you can also paste IDs. Three or more gives a profile worth trusting. Fewer still works, and the result says
              so rather than pretending otherwise.
            </p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={derive} disabled={deriving}>
            {deriving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}
            {deriving ? "Deriving…" : "Derive the profile"}
          </Button>
          {/* Nothing here is billable: the deriver reads the mirror and calls no provider. */}
          <p className="text-xs text-foreground-muted">Reads your HubSpot data only. No credits are used.</p>
        </CardContent>
      </Card>

      {profile && (
        <>
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                What {formatCount(profile.seedCount)} won deal{profile.seedCount === 1 ? "" : "s"} have in common
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {profile.terms.length === 0 ? (
                <p className="text-sm text-foreground-secondary">
                  Nothing was shared by enough of these deals to filter on. Add more seeds, or build
                  the audience by hand.
                </p>
              ) : (
                <ul className="space-y-1 text-sm">
                  {profile.terms.map((term) => (
                    <li key={`${term.field}-${term.value}`} className="flex items-center justify-between gap-4">
                      <span className="text-foreground">
                        <span className="text-foreground-secondary">{FIELD_LABELS[term.field] ?? term.field}:</span> {term.value}
                      </span>
                      {/* The evidence, not just the conclusion. The first question anyone asks of
                          a generated audience is "why these?" */}
                      <Badge variant="outline" className="shrink-0 text-xs text-foreground-secondary">
                        {term.seeds} of {term.stated} ({Math.round(term.share * 100)}%)
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}

              {profile.notes.length > 0 && (
                <ul className="border-border space-y-1 border-t pt-3 text-xs text-foreground-secondary">
                  {profile.notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">2. Suppression — who this play must never surface</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {/* Suppression runs against the mirror BEFORE any paid call, so these are not
                  display filters: they decide what is never discovered and never paid for. */}
              <Toggle
                id="sup-customers"
                checked={suppression.suppressCustomers}
                onChange={(v) => setPolicy("suppressCustomers", v)}
                label="Existing customers"
                hint="Prospecting a customer is the worst thing this feature can do."
              />
              <Toggle
                id="sup-open"
                checked={suppression.suppressOpenDeals}
                onChange={(v) => setPolicy("suppressOpenDeals", v)}
                label="Accounts with an open deal"
              />
              <Toggle
                id="sup-any"
                checked={suppression.suppressAnyExistingCompany}
                onChange={(v) => setPolicy("suppressAnyExistingCompany", v)}
                label="Anything already in HubSpot"
                hint="Strict. Most records in a mature portal are stale and unassigned, so this hides a great deal."
              />
              <Toggle
                id="sup-owner"
                checked={suppression.suppressOtherOwnerAccounts}
                onChange={(v) => setPolicy("suppressOtherOwnerAccounts", v)}
                label="Accounts owned by another rep"
              />
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <Label htmlFor="sup-loss">Suppress after a loss (days)</Label>
                  <input
                    id="sup-loss"
                    type="number"
                    min={0}
                    value={suppression.suppressRecentLossDays}
                    onChange={(e) => setPolicy("suppressRecentLossDays", Math.max(0, Number(e.target.value) || 0))}
                    className={INPUT}
                  />
                  <p className="mt-1 text-xs text-foreground-secondary">0 disables.</p>
                </div>
                <div>
                  <Label htmlFor="sup-surfaced">Don&apos;t re-surface within (days)</Label>
                  <input
                    id="sup-surfaced"
                    type="number"
                    min={0}
                    value={suppression.suppressRecentlySurfacedDays}
                    onChange={(e) => setPolicy("suppressRecentlySurfacedDays", Math.max(0, Number(e.target.value) || 0))}
                    className={INPUT}
                  />
                  <p className="mt-1 text-xs text-foreground-secondary">Stops two plays double-touching an account.</p>
                </div>
                <div>
                  <Label htmlFor="sup-ambiguous">An uncertain match</Label>
                  <select
                    id="sup-ambiguous"
                    value={suppression.ambiguousMatchPolicy}
                    onChange={(e) =>
                      setPolicy("ambiguousMatchPolicy", e.target.value as SuppressionPolicy["ambiguousMatchPolicy"])
                    }
                    className={INPUT}
                  >
                    <option value="review">Send to review</option>
                    <option value="suppress">Suppress it</option>
                    <option value="include">Include it</option>
                  </select>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">3. Enrichment — what gets paid for</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <Toggle
                id="enr-company"
                checked={enrichment.enrichCompanies}
                onChange={(v) => setPlan("enrichCompanies", v)}
                label="Full company detail"
              />
              <div>
                <Label htmlFor="enr-titles">Job titles to target</Label>
                <input
                  id="enr-titles"
                  type="text"
                  value={titlesInput}
                  onChange={(e) => setTitlesInput(e.target.value)}
                  placeholder="e.g. VP Sales, Head of Revenue Operations, CFO"
                  className={INPUT}
                />
                <p className="mt-1 text-xs text-foreground-secondary">
                  Comma-separated. Saved with the play as the people to look for at each account.
                </p>
              </div>
              <div className="sm:max-w-[16rem]">
                <Label htmlFor="enr-people">People per account</Label>
                <input
                  id="enr-people"
                  type="number"
                  min={0}
                  max={MAX_PEOPLE_PER_ACCOUNT}
                  value={enrichment.peoplePerAccount}
                  onChange={(e) =>
                    setPlan(
                      "peoplePerAccount",
                      Math.min(MAX_PEOPLE_PER_ACCOUNT, Math.max(0, Number(e.target.value) || 0))
                    )
                  }
                  className={INPUT}
                />
                <p className="mt-1 text-xs text-foreground-secondary">0 keeps this an account list and fetches nobody.</p>
              </div>
              {/* Disabled rather than hidden when nobody is fetched: the reader should be able to
                  see that the reveal exists and why it is unavailable. */}
              <Toggle
                id="enr-email"
                checked={enrichment.revealEmails && enrichment.peoplePerAccount > 0}
                disabled={enrichment.peoplePerAccount === 0}
                onChange={(v) => setPlan("revealEmails", v)}
                label="Reveal work email"
                hint={
                  enrichment.peoplePerAccount === 0
                    ? "Unavailable while no people are fetched."
                    : "This is the step that turns a company list into personal data about named people."
                }
              />
              <Toggle
                id="enr-phone"
                checked={enrichment.revealPhones && enrichment.peoplePerAccount > 0}
                disabled={enrichment.peoplePerAccount === 0}
                onChange={(v) => setPlan("revealPhones", v)}
                label="Reveal direct dial"
                hint={
                  enrichment.peoplePerAccount === 0
                    ? "Unavailable while no people are fetched."
                    : "The most expensive reveal, and the one least often used."
                }
              />
              <div className="border-border border-t pt-3">
                <p className="text-xs text-foreground-secondary">
                  {steps.length === 0
                    ? "Nothing here is billable. This play produces an account list and spends no credits."
                    : `Billable per accepted account: ${steps.join(", ")}.`}
                </p>
                <p className="mt-1 text-xs text-foreground-muted">
                  Nothing is spent when you save. A run asks you to confirm the cost first.
                </p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">4. Output — size, name and lawful basis</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="sm:max-w-[16rem]">
                <Label htmlFor="out-max">Most accounts per run</Label>
                <input
                  id="out-max"
                  type="number"
                  min={1}
                  max={MAX_ACCOUNTS_CEILING}
                  value={maxAccounts}
                  onChange={(e) =>
                    setMaxAccounts(Math.min(MAX_ACCOUNTS_CEILING, Math.max(1, Number(e.target.value) || 1)))
                  }
                  className={INPUT}
                />
                {/* Discovery is billed per page, so an audience with no ceiling is an open invoice. */}
                <p className="mt-1 text-xs text-foreground-secondary">A ceiling on discovery. At most {formatCount(MAX_ACCOUNTS_CEILING)}.</p>
              </div>
              <div>
                <Label htmlFor="play-name">Name</Label>
                <Input
                  id="play-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Mid-market SaaS lookalikes"
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="basis">Lawful basis note</Label>
                <Input
                  id="basis"
                  value={lawfulBasisNote}
                  onChange={(e) => setLawfulBasisNote(e.target.value)}
                  placeholder="Legitimate interest, Art 6(1)(f); notice sent on first contact"
                  className="mt-1"
                />
                {/* Carried onto every run and into the CSV export, because the export is where
                    the contacting actually happens. */}
                <p className="mt-1 text-xs text-foreground-secondary">
                  Travels with every run of this play and appears as a column in the export.
                </p>
              </div>
              <Button type="button" onClick={save} disabled={saving || name.trim() === ""}>
                {saving ? "Saving…" : "Save play"}
              </Button>
              {name.trim() === "" && <p className="text-xs text-foreground-secondary">A play needs a name before it can be saved.</p>}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
