"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Users,
  Mail,
  RefreshCw,
  Check,
  Calculator,
  CheckCircle2,
} from "lucide-react";
import { type ArrConfig, DEFAULT_ARR_CONFIG } from "@/lib/subscriptions/arr-config";
import { type OrgSettings, DEFAULT_ORG_SETTINGS } from "@/lib/fiscal";

export function GeneralTab() {
  // Org Settings state
  const [orgSettings, setOrgSettings] = useState<OrgSettings>({ ...DEFAULT_ORG_SETTINGS });
  const [savingOrg, setSavingOrg] = useState(false);
  const [orgSaved, setOrgSaved] = useState(false);

  // ARR Config state
  const [arrConfig, setArrConfig] = useState<ArrConfig | null>(null);
  const [savingArrConfig, setSavingArrConfig] = useState(false);
  const [arrConfigSaved, setArrConfigSaved] = useState(false);

  useEffect(() => {
    fetch("/api/settings/arr-config")
      .then((r) => r.json())
      .then((d) => setArrConfig(d))
      .catch(() => setArrConfig({ ...DEFAULT_ARR_CONFIG }));
    fetch("/api/settings/org")
      .then((r) => r.json())
      .then((d) => setOrgSettings({ ...DEFAULT_ORG_SETTINGS, ...d }))
      .catch(() => {});
  }, []);

  async function saveOrgSettings() {
    setSavingOrg(true);
    setOrgSaved(false);
    try {
      const res = await fetch("/api/settings/org", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(orgSettings),
      });
      if (res.ok) {
        const saved = await res.json();
        setOrgSettings(saved);
        setOrgSaved(true);
        setTimeout(() => setOrgSaved(false), 2000);
      }
    } catch {
      // silent
    } finally {
      setSavingOrg(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Organization Settings */}
      <Card>
        <CardHeader>
          <CardTitle>Organization Settings</CardTitle>
          <CardDescription>
            Configure your RevOps OS instance
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid grid-cols-2 gap-6">
            <div>
              <label className="text-sm font-medium text-foreground-secondary">
                Organization Name
              </label>
              <input
                type="text"
                value={orgSettings.orgName}
                onChange={(e) => setOrgSettings({ ...orgSettings, orgName: e.target.value })}
                placeholder="My Company"
                className="mt-1 w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm placeholder:text-foreground-muted"
              />
            </div>
            <div>
              <label className="text-sm font-medium text-foreground-secondary">
                Fiscal Year Start
              </label>
              <select
                value={orgSettings.fiscalYearStartMonth}
                onChange={(e) => setOrgSettings({ ...orgSettings, fiscalYearStartMonth: Number(e.target.value) })}
                className="mt-1 w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm"
              >
                <option value={1}>January</option>
                <option value={2}>February</option>
                <option value={3}>March</option>
                <option value={4}>April</option>
                <option value={5}>May</option>
                <option value={6}>June</option>
                <option value={7}>July</option>
                <option value={8}>August</option>
                <option value={9}>September</option>
                <option value={10}>October</option>
                <option value={11}>November</option>
                <option value={12}>December</option>
              </select>
            </div>
            <div>
              <label className="text-sm font-medium text-foreground-secondary">
                Default Currency
              </label>
              <select
                value={orgSettings.defaultCurrency}
                onChange={(e) => setOrgSettings({ ...orgSettings, defaultCurrency: e.target.value })}
                className="mt-1 w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm"
              >
                <option value="USD">USD</option>
                <option value="EUR">EUR</option>
                <option value="GBP">GBP</option>
                <option value="CAD">CAD</option>
                <option value="AUD">AUD</option>
                <option value="JPY">JPY</option>
              </select>
            </div>
            <div>
              <label className="text-sm font-medium text-foreground-secondary">
                Default Pipeline
              </label>
              <input
                type="text"
                value={orgSettings.defaultPipeline}
                onChange={(e) => setOrgSettings({ ...orgSettings, defaultPipeline: e.target.value })}
                placeholder="Pipeline ID or name"
                className="mt-1 w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm placeholder:text-foreground-muted"
              />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Button onClick={saveOrgSettings} disabled={savingOrg}>
              {savingOrg ? "Saving..." : "Save Settings"}
            </Button>
            {orgSaved && (
              <span className="text-sm text-success flex items-center gap-1">
                <CheckCircle2 className="h-4 w-4" /> Saved
              </span>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Team Members */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle>Team Members</CardTitle>
              <CardDescription>
                Manage team access and roles
              </CardDescription>
            </div>
            <Button className="gap-2" disabled>
              <Mail className="h-4 w-4" />
              Invite Member
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col items-center justify-center py-12 text-center text-foreground-muted">
            <Users className="h-10 w-10 mb-3 text-foreground-muted" />
            <p className="text-sm font-medium text-foreground-secondary">No team members yet</p>
            <p className="text-xs mt-1">
              Team members will appear here after connecting HubSpot.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* ARR Config */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Calculator className="h-5 w-5 text-foreground-secondary" />
            <div>
              <CardTitle>ARR Calculation Settings</CardTitle>
              <CardDescription>
                Configure how Annual Recurring Revenue is calculated from closed-won deals
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-8">
          {arrConfig === null ? (
            <div className="flex items-center justify-center py-12 text-foreground-muted">
              <RefreshCw className="h-5 w-5 animate-spin mr-2" />
              <span className="text-sm">Loading configuration...</span>
            </div>
          ) : (
            <>
              {/* Layer 1 — Deal Filters */}
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Layer 1 — Deal Filters</h3>
                  <p className="text-xs text-foreground-secondary mt-0.5">
                    Restrict ARR calculation to specific pipelines or deal types. Leave blank to include all.
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-sm font-medium text-foreground-secondary">
                      Pipeline IDs
                    </label>
                    <p className="text-xs text-foreground-muted mb-1">
                      One HubSpot pipeline ID per line. Empty = all pipelines.
                    </p>
                    <textarea
                      rows={3}
                      className="w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm font-mono placeholder:text-foreground-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                      placeholder={"default\n12345678"}
                      value={arrConfig.includedPipelines.join("\n")}
                      onChange={(e) =>
                        setArrConfig({
                          ...arrConfig,
                          includedPipelines: e.target.value
                            .split("\n")
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                    />
                  </div>
                  <div>
                    <label className="text-sm font-medium text-foreground-secondary">
                      Deal Types
                    </label>
                    <p className="text-xs text-foreground-muted mb-1">
                      One deal type per line. Must match HubSpot values exactly. Empty = all types.
                    </p>
                    <textarea
                      rows={3}
                      className="w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm font-mono placeholder:text-foreground-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                      placeholder={"newbusiness\nrenewal\nupsell"}
                      value={arrConfig.includedDealTypes.join("\n")}
                      onChange={(e) =>
                        setArrConfig({
                          ...arrConfig,
                          includedDealTypes: e.target.value
                            .split("\n")
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                    />
                  </div>
                </div>
              </div>

              <div className="border-t border-border-subtle" />

              {/* Layer 2 — ARR Methodology */}
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Layer 2 — ARR Methodology</h3>
                  <p className="text-xs text-foreground-secondary mt-0.5">
                    How to compute MRR when a deal has no line items.
                  </p>
                </div>
                <div className="space-y-2">
                  {(
                    [
                      { value: "hs_arr", label: "HubSpot ARR", description: "Use hs_arr field / 12 for all deals" },
                      { value: "net_amount", label: "Net Amount", description: "Use deal amount / term months for all deals" },
                      { value: "hybrid", label: "Hybrid (recommended)", description: "Net amount / term months for multi-year; hs_arr / 12 for annual" },
                    ] as const
                  ).map((opt) => (
                    <label
                      key={opt.value}
                      className="flex items-start gap-3 rounded-lg border border-border px-4 py-3 cursor-pointer hover:bg-surface-hover"
                    >
                      <input
                        type="radio"
                        name="arr-methodology"
                        value={opt.value}
                        checked={arrConfig.methodology === opt.value}
                        onChange={() => setArrConfig({ ...arrConfig, methodology: opt.value })}
                        className="mt-0.5"
                      />
                      <div>
                        <span className="text-sm font-medium text-foreground">{opt.label}</span>
                        <p className="text-xs text-foreground-secondary">{opt.description}</p>
                      </div>
                    </label>
                  ))}
                </div>
              </div>

              <div className="border-t border-border-subtle" />

              {/* Layer 3 — Term Inference */}
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Layer 3 — Term Inference</h3>
                  <p className="text-xs text-foreground-secondary mt-0.5">
                    When a deal has no line items, infer its contract length from the TCV/ACV ratio.
                  </p>
                </div>
                <label className="flex items-center gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={arrConfig.inferMultiYearTerms}
                    onChange={(e) => setArrConfig({ ...arrConfig, inferMultiYearTerms: e.target.checked })}
                    className="rounded border-border"
                  />
                  <span className="text-sm text-foreground-secondary">
                    Infer multi-year terms from TCV/ACV ratio
                  </span>
                </label>
                <div className="grid grid-cols-3 gap-4">
                  <div>
                    <label className="text-sm font-medium text-foreground-secondary">Minimum ratio threshold</label>
                    <p className="text-xs text-foreground-muted mb-1">TCV / ACV must exceed this to trigger inference</p>
                    <input
                      type="number" min={0.1} max={5} step={0.1}
                      disabled={!arrConfig.inferMultiYearTerms}
                      className="w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm disabled:opacity-50 placeholder:text-foreground-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                      value={arrConfig.termInferenceThreshold}
                      onChange={(e) => setArrConfig({ ...arrConfig, termInferenceThreshold: parseFloat(e.target.value) || 1.1 })}
                    />
                  </div>
                  <div>
                    <label className="text-sm font-medium text-foreground-secondary">Maximum term cap (months)</label>
                    <p className="text-xs text-foreground-muted mb-1">Inferred term will not exceed this value</p>
                    <input
                      type="number" min={12} max={120}
                      disabled={!arrConfig.inferMultiYearTerms}
                      className="w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm disabled:opacity-50 placeholder:text-foreground-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                      value={arrConfig.termCapMonths}
                      onChange={(e) => setArrConfig({ ...arrConfig, termCapMonths: parseInt(e.target.value, 10) || 84 })}
                    />
                  </div>
                  <div>
                    <label className="text-sm font-medium text-foreground-secondary">Default term (months)</label>
                    <p className="text-xs text-foreground-muted mb-1">Fallback when no term can be determined</p>
                    <input
                      type="number" min={1}
                      disabled={!arrConfig.inferMultiYearTerms}
                      className="w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm disabled:opacity-50 placeholder:text-foreground-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                      value={arrConfig.defaultTermMonths}
                      onChange={(e) => setArrConfig({ ...arrConfig, defaultTermMonths: parseInt(e.target.value, 10) || 12 })}
                    />
                  </div>
                </div>
              </div>

              <div className="border-t border-border-subtle" />

              {/* Layer 4 — Active Window */}
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Layer 4 — Active Window</h3>
                  <p className="text-xs text-foreground-secondary mt-0.5">
                    When subscription billing begins, and when to flag renewals.
                  </p>
                </div>
                <div className="space-y-2">
                  {(
                    [
                      { value: "first_of_next_month", label: "First of next month", description: "Billing starts on the 1st of the month after close date (Excel model default)" },
                      { value: "close_date", label: "Close date", description: "Billing starts on the exact deal close date" },
                      { value: "billing_start_date", label: "Billing start date field", description: "Use hs_recurring_billing_start_date if set, otherwise first of next month" },
                    ] as const
                  ).map((opt) => (
                    <label
                      key={opt.value}
                      className="flex items-start gap-3 rounded-lg border border-border px-4 py-3 cursor-pointer hover:bg-surface-hover"
                    >
                      <input
                        type="radio"
                        name="arr-effective-start"
                        value={opt.value}
                        checked={arrConfig.effectiveStartBasis === opt.value}
                        onChange={() => setArrConfig({ ...arrConfig, effectiveStartBasis: opt.value })}
                        className="mt-0.5"
                      />
                      <div>
                        <span className="text-sm font-medium text-foreground">{opt.label}</span>
                        <p className="text-xs text-foreground-secondary">{opt.description}</p>
                      </div>
                    </label>
                  ))}
                </div>
                <div className="max-w-xs">
                  <label className="text-sm font-medium text-foreground-secondary">Renewing soon threshold (days)</label>
                  <p className="text-xs text-foreground-muted mb-1">Flag subscriptions expiring within this many days</p>
                  <input
                    type="number" min={1} max={365}
                    className="w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm placeholder:text-foreground-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    value={arrConfig.renewingSoonDays}
                    onChange={(e) => setArrConfig({ ...arrConfig, renewingSoonDays: parseInt(e.target.value, 10) || 90 })}
                  />
                </div>
              </div>

              <div className="border-t border-border-subtle pt-4 flex items-center gap-3">
                <Button
                  onClick={async () => {
                    setSavingArrConfig(true);
                    setArrConfigSaved(false);
                    try {
                      const res = await fetch("/api/settings/arr-config", {
                        method: "PUT",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(arrConfig),
                      });
                      if (!res.ok) {
                        const d = await res.json();
                        throw new Error(d.error || "Save failed");
                      }
                      const updated = await res.json();
                      setArrConfig(updated);
                      setArrConfigSaved(true);
                      setTimeout(() => setArrConfigSaved(false), 3000);
                    } catch {
                      // error silently
                    } finally {
                      setSavingArrConfig(false);
                    }
                  }}
                  disabled={savingArrConfig}
                >
                  {savingArrConfig ? "Saving..." : "Save ARR Config"}
                </Button>
                {arrConfigSaved && (
                  <span className="flex items-center gap-1 text-sm text-green-600">
                    <Check className="h-4 w-4" />
                    Saved
                  </span>
                )}
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
