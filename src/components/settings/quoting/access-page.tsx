"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorText, quotingFetch, useLoad } from "./api";
import { GuideLink, PAGE_GUIDES, PageGuide } from "./page-guide";
import { Check2, ErrorBox, Field, Loading, Panel, SavedNote } from "./ui";

export const ACCESS_MODE_OPTIONS = [
  { value: "OPEN", label: "Open", blurb: "Every signed-in user can see every deal and quote and create quotes on any deal." },
  { value: "QUOTE_OWNERSHIP", label: "Quote ownership", blurb: "Anyone can create a quote on any deal, but a rep sees and edits only the quotes they created." },
  { value: "DEAL_OWNERSHIP", label: "Deal ownership", blurb: "A rep sees deals and quotes only where they are the HubSpot deal owner. Admins see everything." },
  { value: "TEAMS", label: "Teams", blurb: "Like deal ownership, widened to teams: when a teammate owns the deal in HubSpot, you can see it and create or edit quotes on it." },
] as const;

interface Team {
  id: string;
  name: string;
  members: { id: string; name: string; email: string }[];
}
interface OrgUser {
  id: string;
  name: string | null;
  email: string;
}

function TeamEditor({ team, users, onDone }: { team: Team | null; users: OrgUser[]; onDone: () => void }) {
  const [name, setName] = useState(team?.name ?? "");
  const [members, setMembers] = useState<string[]>(team?.members.map((m) => m.id) ?? []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setSaving(true);
    setError(null);
    try {
      await quotingFetch(team ? `teams/${team.id}` : "teams", { method: team ? "PUT" : "POST", body: { name, memberIds: members } });
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="space-y-3 rounded-lg border border-border p-4">
      {error && <ErrorBox>{error}</ErrorBox>}
      <Field label="Team name">
        <Input value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div className="grid gap-2 sm:grid-cols-2">
        {users.map((u) => (
          <Check2 key={u.id} label={u.name || u.email} checked={members.includes(u.id)} onChange={(v) => setMembers((m) => (v ? [...m, u.id] : m.filter((id) => id !== u.id)))} />
        ))}
      </div>
      <div className="flex gap-2">
        <Button size="sm" onClick={save} disabled={saving || !name.trim()}>
          {saving ? "Saving..." : team ? "Save team" : "Create team"}
        </Button>
        <Button size="sm" variant="outline" onClick={onDone} disabled={saving}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function AccessPage({ onChanged }: { onChanged?: () => void }) {
  const mode = useLoad(() => quotingFetch<{ accessMode: string }>("settings/access"));
  const teams = useLoad(() => quotingFetch<{ teams: Team[] }>("teams"));
  const users = useLoad(() => fetch("/api/settings/users").then(async (r) => (r.ok ? ((await r.json()) as { users: OrgUser[] }) : Promise.reject(new Error("Could not load the organization's users.")))));
  const [choice, setChoice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [editing, setEditing] = useState<Team | "new" | null>(null);

  const current = choice ?? mode.data?.accessMode ?? "OPEN";

  async function saveMode() {
    setSaving(true);
    setProblem(null);
    setSaved(false);
    try {
      await quotingFetch("settings/access", { method: "PUT", body: { accessMode: current } });
      setSaved(true);
      mode.reload();
      onChanged?.();
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setSaving(false);
    }
  }
  async function removeTeam(t: Team) {
    if (!window.confirm(`Delete the team ${t.name}?`)) return;
    setProblem(null);
    try {
      await quotingFetch(`teams/${t.id}`, { method: "DELETE" });
      teams.reload();
    } catch (e) {
      setProblem(errorText(e));
    }
  }

  const error = mode.error ?? teams.error ?? users.error ?? problem;
  return (
    <div className="space-y-6">
      <Panel title="Access" description="Who can see which deals and quotes in Quoting.">
        <PageGuide content={PAGE_GUIDES.access} inGuide={onChanged !== undefined} />
        {error && <ErrorBox>{error}</ErrorBox>}
        {saved && <SavedNote>Access mode saved.</SavedNote>}
        {!mode.data && !mode.error && <Loading what="the access mode" />}
        {mode.data && (
          <>
            <div role="radiogroup" aria-label="Access mode" className="space-y-2">
              {ACCESS_MODE_OPTIONS.map((o) => (
                <label key={o.value} className="flex cursor-pointer items-start gap-3 rounded-lg border border-border px-4 py-3 has-[:checked]:border-accent">
                  <input type="radio" name="access-mode" className="mt-1" checked={current === o.value} onChange={() => setChoice(o.value)} />
                  <span>
                    <span className="block text-sm font-medium text-foreground">{o.label}</span>
                    <span className="block text-xs text-foreground-secondary">{o.blurb}</span>
                  </span>
                </label>
              ))}
            </div>
            <Button onClick={saveMode} disabled={saving}>
              {saving ? "Saving..." : "Save access mode"}
            </Button>
          </>
        )}
      </Panel>

      <Panel
        title="Teams"
        description="Teams matter only in Teams mode. Members of a shared team see each other's deals and quotes."
        actions={
          <Button size="sm" variant="outline" disabled={!users.data} onClick={() => setEditing("new")}>
            Add a team
          </Button>
        }
      >
        {!teams.data && !teams.error && <Loading what="teams" />}
        {editing && users.data && (
          <TeamEditor
            key={editing === "new" ? "new" : editing.id}
            team={editing === "new" ? null : editing}
            users={users.data.users}
            onDone={() => {
              setEditing(null);
              teams.reload();
            }}
          />
        )}
        {teams.data && teams.data.teams.length === 0 && !editing && (onChanged ? <p className="text-sm text-foreground-secondary">No teams exist yet. Add a team to use Teams mode.</p> : <GuideLink>No teams exist yet. Add a team to use Teams mode.</GuideLink>)}
        {teams.data?.teams.map((t) => (
          <div key={t.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border px-4 py-3">
            <div>
              <p className="text-sm font-medium text-foreground">{t.name}</p>
              <p className="text-xs text-foreground-muted">{t.members.length ? t.members.map((m) => m.name).join(", ") : "No members"}</p>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant="secondary">{t.members.length} members</Badge>
              <Button size="sm" variant="outline" onClick={() => setEditing(t)}>
                Edit
              </Button>
              <Button size="sm" variant="ghost" onClick={() => removeTeam(t)}>
                Delete
              </Button>
            </div>
          </div>
        ))}
      </Panel>
    </div>
  );
}
