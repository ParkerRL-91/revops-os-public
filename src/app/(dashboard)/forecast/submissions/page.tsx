"use client";

import { useEffect, useState, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useScenarioStore } from "@/lib/forecast/scenario-store";
import { Send, Edit3, Check, X } from "lucide-react";

const CATEGORIES = ["COMMIT", "BEST_CASE", "PIPELINE"] as const;
const CATEGORY_LABELS: Record<string, string> = {
  COMMIT: "Commit",
  BEST_CASE: "Best Case",
  PIPELINE: "Pipeline",
};

const QUARTER_OPTIONS = (() => {
  const now = new Date();
  const year = now.getFullYear();
  const q = Math.ceil((now.getMonth() + 1) / 3);
  const quarters: string[] = [];
  for (let i = 0; i < 4; i++) {
    const qNum = ((q - 1 + i) % 4) + 1;
    const qYear = year + Math.floor((q - 1 + i) / 4);
    quarters.push(`${qYear}-Q${qNum}`);
  }
  return quarters;
})();

interface Submission {
  id: string;
  userId: string;
  period: string;
  forecastCategory: string;
  submittedAmount: number;
  overrideAmount: number | null;
  overrideBy: string | null;
  overrideReason: string | null;
  submittedAt: string;
  overriddenAt: string | null;
}

export default function SubmissionsPage() {
  const { activeScenarioId } = useScenarioStore();
  const [period, setPeriod] = useState(QUARTER_OPTIONS[0]);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [loading, setLoading] = useState(false);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  // Manager override state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [overrideAmt, setOverrideAmt] = useState("");
  const [overrideReason, setOverrideReason] = useState("");

  const fetchSubmissions = useCallback(async () => {
    if (!activeScenarioId || !period) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/forecast/submissions?scenarioId=${activeScenarioId}&period=${period}`);
      if (res.ok) {
        const data = await res.json();
        setSubmissions(data.submissions ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [activeScenarioId, period]);

  useEffect(() => {
    fetchSubmissions();
  }, [fetchSubmissions]);

  const handleSubmit = async (category: string) => {
    if (!activeScenarioId || !amounts[category]) return;
    setSubmitting(true);
    try {
      await fetch("/api/forecast/submissions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scenarioId: activeScenarioId,
          period,
          forecastCategory: category,
          submittedAmount: parseFloat(amounts[category]),
        }),
      });
      await fetchSubmissions();
      setAmounts((prev) => ({ ...prev, [category]: "" }));
    } finally {
      setSubmitting(false);
    }
  };

  const handleOverride = async (submissionId: string) => {
    if (!overrideAmt || !overrideReason.trim()) return;
    try {
      await fetch("/api/forecast/submissions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          submissionId,
          overrideAmount: parseFloat(overrideAmt),
          overrideReason,
        }),
      });
      setEditingId(null);
      setOverrideAmt("");
      setOverrideReason("");
      await fetchSubmissions();
    } catch { /* ignore */ }
  };

  const mySubmissions = submissions.filter((s) => !s.overrideBy || s.overrideBy === s.userId);
  const fmt = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

  return (
    <div className="space-y-6">
      {/* Period selector */}
      <div className="flex items-center gap-4">
        <label className="text-sm font-medium text-muted-foreground">Period:</label>
        <select
          value={period}
          onChange={(e) => setPeriod(e.target.value)}
          className="rounded-md border border-border bg-background px-3 py-1.5 text-sm"
        >
          {QUARTER_OPTIONS.map((q) => (
            <option key={q} value={q}>{q}</option>
          ))}
        </select>
      </div>

      {/* Rep Submission Form */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Send className="h-4 w-4" /> Submit Forecast
          </CardTitle>
          <CardDescription>
            Enter your forecast for {period} by category
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 sm:grid-cols-3">
            {CATEGORIES.map((cat) => {
              const existing = mySubmissions.find((s) => s.forecastCategory === cat);
              return (
                <div key={cat} className="space-y-2">
                  <label className="text-sm font-medium">{CATEGORY_LABELS[cat]}</label>
                  {existing && (
                    <p className="text-xs text-muted-foreground">
                      Current: {fmt(existing.submittedAmount)} — {new Date(existing.submittedAt).toLocaleDateString()}
                    </p>
                  )}
                  <div className="flex gap-2">
                    <input
                      type="number"
                      placeholder="Amount"
                      value={amounts[cat] ?? ""}
                      onChange={(e) => setAmounts((prev) => ({ ...prev, [cat]: e.target.value }))}
                      className="flex-1 rounded-md border border-border bg-background px-3 py-1.5 text-sm"
                    />
                    <Button
                      size="sm"
                      onClick={() => handleSubmit(cat)}
                      disabled={submitting || !amounts[cat]}
                    >
                      {existing ? "Update" : "Submit"}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {/* Manager Review Panel */}
      {submissions.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Edit3 className="h-4 w-4" /> All Submissions — {period}
            </CardTitle>
            <CardDescription>
              Review rep submissions and apply overrides
            </CardDescription>
          </CardHeader>
          <CardContent>
            {loading ? (
              <p className="text-sm text-muted-foreground">Loading...</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="pb-2 pr-4">Category</th>
                      <th className="pb-2 pr-4">Submitted</th>
                      <th className="pb-2 pr-4">Override</th>
                      <th className="pb-2 pr-4">Reason</th>
                      <th className="pb-2 pr-4">Submitted At</th>
                      <th className="pb-2">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {submissions.map((s) => (
                      <tr key={s.id} className="border-b border-border/50">
                        <td className="py-2 pr-4">
                          <Badge variant="outline">{CATEGORY_LABELS[s.forecastCategory] ?? s.forecastCategory}</Badge>
                        </td>
                        <td className="py-2 pr-4 font-mono">{fmt(s.submittedAmount)}</td>
                        <td className="py-2 pr-4 font-mono">
                          {editingId === s.id ? (
                            <input
                              type="number"
                              value={overrideAmt}
                              onChange={(e) => setOverrideAmt(e.target.value)}
                              className="w-28 rounded border border-border bg-background px-2 py-1 text-sm"
                              placeholder="Amount"
                            />
                          ) : s.overrideAmount !== null ? (
                            <span className={s.overrideAmount !== s.submittedAmount ? "text-yellow-500" : ""}>
                              {fmt(s.overrideAmount)}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="py-2 pr-4 text-xs text-muted-foreground max-w-[200px] truncate">
                          {editingId === s.id ? (
                            <input
                              type="text"
                              value={overrideReason}
                              onChange={(e) => setOverrideReason(e.target.value)}
                              className="w-full rounded border border-border bg-background px-2 py-1 text-sm"
                              placeholder="Reason for override"
                            />
                          ) : (
                            s.overrideReason ?? "—"
                          )}
                        </td>
                        <td className="py-2 pr-4 text-xs text-muted-foreground">
                          {new Date(s.submittedAt).toLocaleString()}
                        </td>
                        <td className="py-2">
                          {editingId === s.id ? (
                            <div className="flex gap-1">
                              <Button size="sm" variant="ghost" onClick={() => handleOverride(s.id)}>
                                <Check className="h-3 w-3" />
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => setEditingId(null)}>
                                <X className="h-3 w-3" />
                              </Button>
                            </div>
                          ) : (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                setEditingId(s.id);
                                setOverrideAmt(s.overrideAmount?.toString() ?? s.submittedAmount.toString());
                                setOverrideReason(s.overrideReason ?? "");
                              }}
                            >
                              Override
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
