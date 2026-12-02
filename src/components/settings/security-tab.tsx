"use client";

import { useEffect, useState, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Key, Copy, Trash2, Plus } from "lucide-react";
import { FieldVisibilityConfig } from "@/components/settings/field-visibility-config";
import { TeamMembersTab } from "@/components/settings/team-members-tab";

interface ApiKeyInfo {
  id: string;
  name: string;
  keyPrefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export function SecurityTab() {
  const [keys, setKeys] = useState<ApiKeyInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [newKeyName, setNewKeyName] = useState("");
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const fetchKeys = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/settings/api-keys");
      if (res.ok) {
        const data = await res.json();
        setKeys(data.keys ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchKeys(); }, [fetchKeys]);

  const handleCreate = async () => {
    if (!newKeyName.trim()) return;
    setCreating(true);
    try {
      const res = await fetch("/api/settings/api-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newKeyName }),
      });
      if (res.ok) {
        const data = await res.json();
        setCreatedKey(data.key);
        setNewKeyName("");
        await fetchKeys();
      }
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (keyId: string) => {
    if (!confirm("Revoke this API key? This cannot be undone.")) return;
    await fetch("/api/settings/api-keys", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keyId }),
    });
    await fetchKeys();
  };

  const activeKeys = keys.filter((k) => !k.revokedAt);
  const revokedKeys = keys.filter((k) => k.revokedAt);

  return (
    <div className="space-y-6">
      {/* Team Members */}
      <TeamMembersTab />

      {/* API Keys */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Key className="h-4 w-4" /> API Keys
          </CardTitle>
          <CardDescription>
            Create read-only API keys for external integrations
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Create new key */}
          <div className="flex gap-2">
            <input
              type="text"
              placeholder="Key name (e.g. Zapier Integration)"
              value={newKeyName}
              onChange={(e) => setNewKeyName(e.target.value)}
              className="flex-1 rounded-md border border-border bg-background px-3 py-1.5 text-sm"
            />
            <Button size="sm" onClick={handleCreate} disabled={creating || !newKeyName.trim()}>
              <Plus className="h-3 w-3 mr-1" /> Create
            </Button>
          </div>

          {/* Show newly created key */}
          {createdKey && (
            <div className="rounded-md border border-green-500/30 bg-green-500/5 p-3">
              <p className="text-xs font-medium text-green-500 mb-1">
                API key created. Copy it now — it won&apos;t be shown again.
              </p>
              <div className="flex items-center gap-2">
                <code className="text-xs font-mono bg-background px-2 py-1 rounded flex-1 truncate">
                  {createdKey}
                </code>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    navigator.clipboard.writeText(createdKey);
                  }}
                >
                  <Copy className="h-3 w-3" />
                </Button>
              </div>
            </div>
          )}

          {/* Active keys */}
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading...</p>
          ) : activeKeys.length === 0 ? (
            <p className="text-sm text-muted-foreground">No active API keys</p>
          ) : (
            <div className="space-y-2">
              {activeKeys.map((key) => (
                <div key={key.id} className="flex items-center justify-between rounded-md border border-border p-3">
                  <div>
                    <p className="text-sm font-medium">{key.name}</p>
                    <p className="text-xs text-muted-foreground font-mono">{key.keyPrefix}...</p>
                    <p className="text-xs text-muted-foreground">
                      Created {new Date(key.createdAt).toLocaleDateString()}
                      {key.lastUsedAt && ` · Last used ${new Date(key.lastUsedAt).toLocaleDateString()}`}
                    </p>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => handleRevoke(key.id)}>
                    <Trash2 className="h-3 w-3 text-red-500" />
                  </Button>
                </div>
              ))}
            </div>
          )}

          {/* Revoked keys */}
          {revokedKeys.length > 0 && (
            <div className="mt-4">
              <p className="text-xs font-medium text-muted-foreground mb-2">Revoked Keys</p>
              {revokedKeys.map((key) => (
                <div key={key.id} className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
                  <span className="font-mono">{key.keyPrefix}...</span>
                  <span>{key.name}</span>
                  <Badge variant="outline" className="text-red-500">Revoked</Badge>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Field Visibility config */}
      <Card>
        <CardHeader>
          <CardTitle>Field Visibility</CardTitle>
          <CardDescription>
            Restrict sensitive CRM fields (discount, margin, commission) to specific roles.
            Rules are enforced on every record-level read: raw record views, deal and
            account lists, drill-downs, snapshot rows, and record-level API responses
            (including read-only API keys, which are scoped to the viewer role). Restricted
            fields are stripped from those responses before they reach an unauthorized role.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <FieldVisibilityConfig />
          <div className="rounded-md border border-border p-3 text-xs text-muted-foreground">
            <p className="font-medium mb-1">Role hierarchy:</p>
            <ul className="list-disc ml-4 space-y-1">
              <li><strong>Viewer</strong> — Can see unrestricted fields only</li>
              <li><strong>Manager</strong> — Can see unrestricted + manager-restricted fields</li>
              <li><strong>Admin</strong> — Can see all fields</li>
            </ul>
          </div>
          <div className="rounded-md border border-border p-3 text-xs text-muted-foreground">
            <p className="font-medium mb-1">What these rules do not cover:</p>
            <p>
              Derived aggregate metrics — org-wide totals, averages, win rates, coverage
              ratios, and trend charts — are still computed from restricted fields and
              remain visible to every role. A rule on <code>deals.amount</code> hides each
              deal&apos;s amount from record-level responses, but aggregate revenue figures
              on dashboards are not redacted.
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
