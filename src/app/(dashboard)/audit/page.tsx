"use client";

import { useEffect, useState, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Shield, ChevronLeft, ChevronRight, AlertCircle } from "lucide-react";

interface AuditEntry {
  id: string;
  userId: string | null;
  userName: string | null;
  userEmail: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  changes: Record<string, { before?: unknown; after?: unknown }> | null;
  ipAddress: string | null;
  createdAt: string;
}

function displayUser(entry: AuditEntry): string {
  if (entry.userName) return entry.userName;
  if (entry.userEmail) return entry.userEmail;
  if (entry.userId?.startsWith("api-key-")) return "API key";
  return "Unknown user";
}

const ACTION_COLORS: Record<string, string> = {
  create: "bg-green-500/10 text-green-500",
  update: "bg-blue-500/10 text-blue-500",
  delete: "bg-red-500/10 text-red-500",
  revoke: "bg-red-500/10 text-red-500",
};

function getActionColor(action: string): string {
  for (const [key, color] of Object.entries(ACTION_COLORS)) {
    if (action.includes(key)) return color;
  }
  return "bg-muted text-muted-foreground";
}

function formatChangeValue(value: unknown): string {
  if (value === null || value === undefined) return "∅";
  if (typeof value === "object") return JSON.stringify(value, null, 2);
  return String(value);
}

export default function AuditPage() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [actionFilter, setActionFilter] = useState("");
  const [entityFilter, setEntityFilter] = useState("");
  const limit = 50;

  const fetchEntries = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
      if (actionFilter) params.set("action", actionFilter);
      if (entityFilter) params.set("entityType", entityFilter);
      const res = await fetch(`/api/audit?${params}`);
      if (!res.ok) throw new Error(`Failed to load the audit log (status ${res.status}).`);
      const data = await res.json();
      setEntries(data.entries ?? []);
      setTotal(data.total ?? 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load the audit log.");
      setEntries([]);
    } finally {
      setLoading(false);
    }
  }, [offset, actionFilter, entityFilter]);

  useEffect(() => { fetchEntries(); }, [fetchEntries]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <Shield className="h-6 w-6" /> Audit Log
        </h1>
        <p className="text-sm text-muted-foreground">All system changes with full audit trail</p>
      </div>

      {/* Filters */}
      <div className="flex gap-4">
        <input
          type="text"
          placeholder="Filter by action..."
          value={actionFilter}
          onChange={(e) => { setActionFilter(e.target.value); setOffset(0); }}
          className="rounded-md border border-border bg-background px-3 py-1.5 text-sm"
        />
        <input
          type="text"
          placeholder="Filter by entity type..."
          value={entityFilter}
          onChange={(e) => { setEntityFilter(e.target.value); setOffset(0); }}
          className="rounded-md border border-border bg-background px-3 py-1.5 text-sm"
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Activity</CardTitle>
          <CardDescription>{total} entries</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-sm text-muted-foreground py-4">Loading the audit log...</p>
          ) : error ? (
            <div className="flex flex-col items-center gap-3 py-10 text-center">
              <AlertCircle className="h-7 w-7 text-danger" />
              <p className="text-sm font-medium text-foreground">We could not load the audit log.</p>
              <p className="max-w-md text-sm text-muted-foreground">{error}</p>
              <Button variant="outline" size="sm" onClick={fetchEntries}>Retry loading the audit log</Button>
            </div>
          ) : entries.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-10 text-center">
              <Shield className="h-7 w-7 text-muted-foreground" />
              <p className="text-sm font-medium text-foreground">
                {actionFilter || entityFilter
                  ? "No audit entries match the filters you applied."
                  : "No audit entries have been recorded yet."}
              </p>
              <p className="max-w-md text-sm text-muted-foreground">
                {actionFilter || entityFilter
                  ? "Clear the action or entity-type filters above to see the full audit trail."
                  : "The audit log records administrative configuration changes, role and permission changes, and API key creation and revocation. Entries will appear here as those actions occur."}
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {entries.map((entry) => (
                <div key={entry.id} className="flex items-start gap-3 border-b border-border/30 py-3">
                  <Badge className={getActionColor(entry.action)}>{entry.action}</Badge>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 text-sm">
                      <span className="font-medium text-foreground">{displayUser(entry)}</span>
                      {entry.entityType && (
                        <span className="text-muted-foreground">{entry.entityType}</span>
                      )}
                      {entry.entityId && (
                        <span className="text-xs font-mono text-muted-foreground truncate max-w-[200px]">{entry.entityId}</span>
                      )}
                    </div>
                    {entry.changes && Object.keys(entry.changes).length > 0 && (
                      <div className="mt-1 space-y-1 text-xs text-muted-foreground">
                        {Object.entries(entry.changes).map(([field, { before, after }]) => {
                          const beforeStr = formatChangeValue(before);
                          const afterStr = formatChangeValue(after);
                          const isMultiline = beforeStr.includes("\n") || afterStr.includes("\n");
                          if (isMultiline) {
                            return (
                              <div key={field} className="mr-3">
                                <span className="font-medium">{field}:</span>
                                <div className="mt-0.5 grid grid-cols-2 gap-2">
                                  <pre className="whitespace-pre-wrap break-words rounded bg-muted/50 p-1.5 font-mono text-[11px]">
                                    {beforeStr}
                                  </pre>
                                  <pre className="whitespace-pre-wrap break-words rounded bg-muted/50 p-1.5 font-mono text-[11px]">
                                    {afterStr}
                                  </pre>
                                </div>
                              </div>
                            );
                          }
                          return (
                            <span key={field} className="mr-3 inline-block">
                              {field}: {beforeStr} → {afterStr}
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground whitespace-nowrap">
                    {new Date(entry.createdAt).toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Pagination */}
          {total > limit && (
            <div className="flex items-center justify-between mt-4">
              <Button
                size="sm"
                variant="ghost"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - limit))}
              >
                <ChevronLeft className="h-4 w-4" /> Previous
              </Button>
              <span className="text-sm text-muted-foreground">
                {offset + 1}–{Math.min(offset + limit, total)} of {total}
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={offset + limit >= total}
                onClick={() => setOffset(offset + limit)}
              >
                Next <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
