"use client";

import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorText, quotingFetch, useLoad } from "./api";
import { GuideLink, PAGE_GUIDES, PageGuide } from "./page-guide";
import { chainToDraft, draftToChain, validateChainDraft, type ChainDraftStep, type ChainStep } from "./setup-status";
import { Check2, ErrorBox, Field, Loading, Panel, SavedNote, Select } from "./ui";

export interface Approver {
  id: string;
  name: string;
  email: string;
  role: string;
}
export interface ApprovalSettings {
  configured: boolean;
  approvalThresholdAmount: number | null;
  requireApprovalOnOverride: boolean;
  requireApprovalAlways: boolean;
  staleApprovalHours: number;
  styleLocked: boolean;
  accessMode: string;
  chain: ChainStep[];
}
export interface SettingsPayload {
  settings: ApprovalSettings;
  approvers: Approver[];
}

export const loadSettings = () => quotingFetch<SettingsPayload>("settings");

export function ApprovalsPage({ onChanged }: { onChanged?: () => void }) {
  const { data, error, reload } = useLoad(loadSettings);
  const [threshold, setThreshold] = useState("");
  const [always, setAlways] = useState(false);
  const [onOverride, setOnOverride] = useState(true);
  const [staleHours, setStaleHours] = useState("48");
  const [styleLocked, setStyleLocked] = useState(false);
  const [draft, setDraft] = useState<ChainDraftStep[]>([]);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!data) return;
    const s = data.settings;
    setThreshold(s.approvalThresholdAmount === null ? "" : String(s.approvalThresholdAmount));
    setAlways(s.requireApprovalAlways);
    setOnOverride(s.requireApprovalOnOverride);
    setStaleHours(String(s.staleApprovalHours));
    setStyleLocked(s.styleLocked);
    setDraft(chainToDraft(s.chain));
  }, [data]);

  const approvers = data?.approvers ?? [];
  const patchStep = (i: number, p: Partial<ChainDraftStep>) => setDraft((d) => d.map((s, j) => (j === i ? { ...s, ...p } : s)));

  async function save() {
    setProblem(null);
    setSaved(false);
    const invalid = validateChainDraft(draft);
    if (invalid) return setProblem(invalid);
    setSaving(true);
    try {
      await quotingFetch("settings", {
        method: "PUT",
        body: {
          approvalThresholdAmount: threshold.trim() === "" ? null : Number(threshold),
          requireApprovalAlways: always,
          requireApprovalOnOverride: onOverride,
          staleApprovalHours: Number(staleHours),
          styleLocked,
          chain: draftToChain(draft),
        },
      });
      setSaved(true);
      reload();
      onChanged?.();
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Panel title="Approvals" description="When a quote needs approval and who approves it, step by step. Only managers and admins of this organization can be approvers.">
      <PageGuide content={PAGE_GUIDES.approvals} inGuide={onChanged !== undefined} />
      {(error || problem) && <ErrorBox>{error ?? problem}</ErrorBox>}
      {saved && <SavedNote>Approval settings saved.</SavedNote>}
      {!data && !error && <Loading what="approval settings" />}
      {data && (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Approval threshold (deal amount)" hint="Quotes at or above this amount need approval. Leave empty for no amount threshold.">
              <Input type="number" min={0} value={threshold} onChange={(e) => setThreshold(e.target.value)} />
            </Field>
            <Field label="Approval goes stale after (hours)" hint="An approval that waits longer than this is flagged as stale. Whole hours from 1 to 720.">
              <Input type="number" min={1} max={720} value={staleHours} onChange={(e) => setStaleHours(e.target.value)} />
            </Field>
          </div>
          <div className="space-y-2">
            <Check2 checked={always} onChange={setAlways} label="Every quote needs approval before export" />
            <Check2 checked={onOverride} onChange={setOnOverride} label="A pricing override needs approval" />
            <Check2 checked={styleLocked} onChange={setStyleLocked} label="Lock the template style so reps cannot change the look" />
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-foreground">Approval chain</h3>
            <p className="text-xs text-foreground-muted">Steps run in order. A single approver decides alone, an any-of group needs one of its members, and the manager step goes to the deal owner&apos;s manager role.</p>
            {draft.length === 0 && (onChanged ? <p className="text-sm text-foreground-secondary">No steps. A quote that needs approval has nobody to route to until you add one.</p> : <GuideLink>No steps. A quote that needs approval has nobody to route to until you add one.</GuideLink>)}
            {draft.map((step, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2">
                <span className="text-sm font-medium text-foreground">Step {i + 1}</span>
                <Select aria-label={`Step ${i + 1} type`} className="w-44" value={step.kind} onChange={(e) => patchStep(i, { kind: e.target.value as ChainDraftStep["kind"], userIds: [] })}>
                  <option value="user">One approver</option>
                  <option value="anyOf">Any of a group</option>
                  <option value="manager">Manager role</option>
                </Select>
                {step.kind === "user" && (
                  <Select aria-label={`Step ${i + 1} approver`} className="w-60" value={step.userIds[0] ?? ""} onChange={(e) => patchStep(i, { userIds: e.target.value ? [e.target.value] : [] })}>
                    <option value="">Choose an approver</option>
                    {approvers.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.role})
                      </option>
                    ))}
                  </Select>
                )}
                {step.kind === "anyOf" && (
                  <div className="flex flex-wrap gap-3">
                    {approvers.map((a) => (
                      <Check2 key={a.id} label={a.name} checked={step.userIds.includes(a.id)} onChange={(v) => patchStep(i, { userIds: v ? [...step.userIds, a.id] : step.userIds.filter((id) => id !== a.id) })} />
                    ))}
                  </div>
                )}
                <Button size="icon" variant="ghost" className="ml-auto" aria-label={`Remove step ${i + 1}`} onClick={() => setDraft((d) => d.filter((_, j) => j !== i))}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
            ))}
            <Button variant="outline" size="sm" onClick={() => setDraft((d) => [...d, { kind: "user", userIds: [] }])}>
              <Plus className="mr-1 h-4 w-4" />
              Add a step
            </Button>
          </div>
          <Button onClick={save} disabled={saving}>
            {saving ? "Saving..." : "Save approval settings"}
          </Button>
        </>
      )}
    </Panel>
  );
}
