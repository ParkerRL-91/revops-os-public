"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import {
  Search,
  Brain,
  Loader2,
  X,
  Database,
  ChevronDown,
  ChevronUp,
  Play,
  Code,
  MessageSquare,
  Bookmark,
  AlertTriangle,
} from "lucide-react";
import { cn } from "@/lib/utils";

// ─── Types ──────────────────────────────────────────────────────

interface FilterSpec {
  field: string;
  op: string;
  value: string;
}

interface NLQResult {
  interpretation: string;
  filters: FilterSpec[];
  sql: string;
  results: Record<string, unknown>[];
  rowCount: number;
  aiGenerated: boolean;
  error?: string;
}

interface ConversationEntry {
  role: "user" | "assistant";
  content: string;
  result?: NLQResult;
  timestamp: number;
}

// ─── Command Palette ────────────────────────────────────────────

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [conversation, setConversation] = useState<ConversationEntry[]>([]);
  const [showSql, setShowSql] = useState(false);
  const [showData, setShowData] = useState(false);
  const [pendingTranslation, setPendingTranslation] = useState<NLQResult | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Cmd+K / Ctrl+K to toggle
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
      if (e.key === "Escape" && open) {
        setOpen(false);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open]);

  // Focus input when opened
  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 100);
    } else {
      // Reset state on close
      setPendingTranslation(null);
      setQuery("");
      setShowSql(false);
      setShowData(false);
    }
  }, [open]);

  // Auto-scroll conversation
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [conversation, pendingTranslation]);

  const latestResult = conversation.filter((c) => c.role === "assistant" && c.result).pop()?.result ?? null;

  // Build conversation history for refinement
  const getConversationHistory = useCallback((): string[] => {
    return conversation
      .filter((c) => c.role === "user")
      .map((c) => c.content);
  }, [conversation]);

  const handleSubmit = useCallback(async () => {
    if (!query.trim() || loading) return;

    const userMessage = query.trim();
    setQuery("");
    setLoading(true);
    setShowData(false);
    setShowSql(false);
    setPendingTranslation(null);

    // Add user message to conversation
    setConversation((prev) => [
      ...prev,
      { role: "user", content: userMessage, timestamp: Date.now() },
    ]);

    try {
      const history = getConversationHistory();
      const res = await fetch("/api/nlq", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: userMessage,
          conversationHistory: history.length > 0 ? [...history, userMessage] : undefined,
        }),
      });
      const data: NLQResult = await res.json();

      // Add assistant response
      setConversation((prev) => [
        ...prev,
        {
          role: "assistant",
          content: data.interpretation || data.error || "No results found.",
          result: data,
          timestamp: Date.now(),
        },
      ]);
    } catch {
      setConversation((prev) => [
        ...prev,
        {
          role: "assistant",
          content: "Failed to process your question. Please try again.",
          timestamp: Date.now(),
        },
      ]);
    }
    setLoading(false);
  }, [query, loading, getConversationHistory]);

  const handleNewConversation = useCallback(() => {
    setConversation([]);
    setPendingTranslation(null);
    setShowData(false);
    setShowSql(false);
    setQuery("");
    inputRef.current?.focus();
  }, []);

  const handleSaveAsRecipe = useCallback(() => {
    if (!latestResult?.sql) return;
    // Navigate to recipes page with pre-populated query
    const params = new URLSearchParams({
      prefill: "true",
      sql: latestResult.sql,
      name: latestResult.interpretation || "NLQ Query",
    });
    window.location.href = `/recipes?${params.toString()}`;
  }, [latestResult]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh]">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm"
        onClick={() => setOpen(false)}
      />

      {/* Palette */}
      <div className="relative w-full max-w-2xl rounded-2xl border border-border bg-background shadow-2xl flex flex-col max-h-[75vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-2 border-b border-border">
          <div className="flex items-center gap-2">
            <Brain className="h-4 w-4 text-violet-400" />
            <span className="text-xs font-medium text-foreground-secondary">
              Natural Language Query
            </span>
            {conversation.length > 0 && (
              <span className="text-xs text-foreground-secondary/60">
                ({conversation.filter((c) => c.role === "user").length} messages)
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {conversation.length > 0 && (
              <button
                onClick={handleNewConversation}
                className="text-xs text-foreground-secondary hover:text-foreground px-2 py-0.5 rounded border border-border hover:bg-background-elevated"
              >
                New query
              </button>
            )}
            <kbd className="hidden sm:inline-flex items-center gap-0.5 rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground-secondary">
              ESC
            </kbd>
            <button
              onClick={() => setOpen(false)}
              className="text-foreground-secondary hover:text-foreground sm:hidden"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Conversation area */}
        <div
          ref={scrollRef}
          className="flex-1 overflow-y-auto min-h-0"
        >
          {/* Empty state */}
          {conversation.length === 0 && (
            <div className="p-6 text-center">
              <Brain className="h-8 w-8 text-violet-400/50 mx-auto mb-2" />
              <p className="text-sm text-foreground-secondary">
                Ask questions about your pipeline, deals, and team in plain English
              </p>
              <p className="text-xs text-foreground-secondary/60 mt-1">
                You can refine results by asking follow-up questions
              </p>
              <div className="mt-4 flex flex-wrap gap-2 justify-center">
                {[
                  "Show me open deals over $100K closing this quarter",
                  "How many deals did we close last month?",
                  "Which deals have been stale for 14+ days?",
                  "What's our total pipeline value?",
                ].map((q) => (
                  <button
                    key={q}
                    onClick={() => setQuery(q)}
                    className="rounded-full border border-border px-3 py-1 text-xs text-foreground-secondary hover:bg-background-elevated hover:text-foreground"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Conversation messages */}
          {conversation.length > 0 && (
            <div className="p-4 space-y-3">
              {conversation.map((entry, idx) => (
                <div key={idx}>
                  {entry.role === "user" ? (
                    <div className="flex items-start gap-2">
                      <MessageSquare className="h-3.5 w-3.5 text-foreground-secondary flex-shrink-0 mt-0.5" />
                      <p className="text-sm text-foreground">{entry.content}</p>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-border bg-background-elevated p-3 space-y-2">
                      {/* Interpretation */}
                      <p className="text-sm text-foreground leading-relaxed">
                        {entry.result?.error ? (
                          <span className="flex items-start gap-1.5">
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-400 flex-shrink-0 mt-0.5" />
                            {entry.result.error}
                          </span>
                        ) : (
                          entry.content
                        )}
                      </p>

                      {/* Filters display */}
                      {entry.result?.filters && entry.result.filters.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {entry.result.filters.map((f, fIdx) => (
                            <span
                              key={fIdx}
                              className="inline-flex items-center rounded-full bg-violet-500/10 px-2 py-0.5 text-[10px] text-violet-400 border border-violet-500/20"
                            >
                              {f.field} {f.op} {f.value}
                            </span>
                          ))}
                        </div>
                      )}

                      {/* Row count + confidence */}
                      {entry.result && !entry.result.error && (
                        <div className="flex items-center gap-3 text-xs text-foreground-secondary">
                          {entry.result.rowCount > 0 && (
                            <span className="flex items-center gap-1">
                              <Database className="h-3 w-3" />
                              {entry.result.rowCount} row{entry.result.rowCount !== 1 ? "s" : ""}
                            </span>
                          )}
                          {entry.result.aiGenerated && (
                            <span className="flex items-center gap-1 text-violet-400">
                              <Brain className="h-3 w-3" />
                              AI
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Results actions bar — shown when we have results from the latest message */}
        {latestResult && !latestResult.error && latestResult.rowCount > 0 && (
          <div className="border-t border-border px-4 py-2 flex items-center gap-2">
            {/* Toggle data table */}
            <button
              onClick={() => setShowData(!showData)}
              className={cn(
                "flex items-center gap-1.5 text-xs px-2 py-1 rounded border",
                showData
                  ? "bg-violet-500/10 border-violet-500/30 text-violet-400"
                  : "border-border text-foreground-secondary hover:text-foreground hover:bg-background-elevated"
              )}
            >
              <Database className="h-3 w-3" />
              {showData ? "Hide data" : "Show data"}
            </button>

            {/* Toggle SQL */}
            <button
              onClick={() => setShowSql(!showSql)}
              className={cn(
                "flex items-center gap-1.5 text-xs px-2 py-1 rounded border",
                showSql
                  ? "bg-violet-500/10 border-violet-500/30 text-violet-400"
                  : "border-border text-foreground-secondary hover:text-foreground hover:bg-background-elevated"
              )}
            >
              <Code className="h-3 w-3" />
              {showSql ? "Hide SQL" : "View SQL"}
            </button>

            {/* Save as Recipe */}
            <button
              onClick={handleSaveAsRecipe}
              className="flex items-center gap-1.5 text-xs px-2 py-1 rounded border border-border text-foreground-secondary hover:text-foreground hover:bg-background-elevated ml-auto"
            >
              <Bookmark className="h-3 w-3" />
              Save as recipe
            </button>
          </div>
        )}

        {/* SQL view */}
        {showSql && latestResult?.sql && (
          <div className="border-t border-border px-4 py-2">
            <pre className="rounded-lg border border-border bg-background p-3 overflow-auto text-xs text-foreground-secondary max-h-32">
              {latestResult.sql}
            </pre>
          </div>
        )}

        {/* Data table */}
        {showData && latestResult?.results && latestResult.results.length > 0 && (
          <div className="border-t border-border px-4 py-2">
            <div className="max-h-48 overflow-auto rounded-lg border border-border">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border bg-background sticky top-0">
                    {Object.keys(latestResult.results[0]).map((key) => (
                      <th
                        key={key}
                        className="px-3 py-1.5 text-left text-foreground-secondary font-medium whitespace-nowrap"
                      >
                        {key}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {latestResult.results.slice(0, 50).map((row, idx) => (
                    <tr
                      key={idx}
                      className="border-b border-border last:border-0 hover:bg-background-elevated"
                    >
                      {Object.values(row).map((val, vIdx) => (
                        <td
                          key={vIdx}
                          className="px-3 py-1.5 text-foreground truncate max-w-[200px]"
                        >
                          {val === null ? "—" : String(val)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {latestResult.rowCount > 50 && (
              <p className="text-[10px] text-foreground-secondary mt-1">
                Showing 50 of {latestResult.rowCount} rows
              </p>
            )}
          </div>
        )}

        {/* Input */}
        <div className="flex items-center gap-3 border-t border-border px-4 py-3">
          {loading ? (
            <Loader2 className="h-5 w-5 animate-spin text-violet-400 flex-shrink-0" />
          ) : (
            <Search className="h-5 w-5 text-foreground-secondary flex-shrink-0" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSubmit()}
            placeholder={
              conversation.length > 0
                ? "Refine your query..."
                : "Ask about your deals, pipeline, team..."
            }
            className="flex-1 bg-transparent text-sm text-foreground placeholder:text-foreground-secondary outline-none"
            disabled={loading}
          />
          <button
            onClick={handleSubmit}
            disabled={!query.trim() || loading}
            className={cn(
              "flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
              query.trim() && !loading
                ? "bg-violet-600 text-white hover:bg-violet-500"
                : "bg-background-elevated text-foreground-secondary cursor-not-allowed"
            )}
          >
            <Play className="h-3 w-3" />
            Run
          </button>
        </div>
      </div>
    </div>
  );
}
