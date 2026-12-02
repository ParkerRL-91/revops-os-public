"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FetchJsonError, fetchJson } from "@/lib/fetch-json";

interface ApolloConnectFormProps {
  /** True when a verified Apollo key is stored for this org. */
  connected: boolean;
  /** Called after any successful connect or disconnect so the page reloads its sources. */
  onChanged: () => void;
}

const RESULT_TEXT: Record<string, string> = {
  ok: "Apollo accepted the key. It is stored encrypted and is never shown again.",
  invalid_key: "Apollo rejected that key, so nothing was stored. Copy it again from Apollo → Settings → API Keys.",
  error: "Apollo could not be reached, so nothing was stored. Try again in a minute.",
};

/**
 * Connects Apollo with an API key. Checking the key uses Apollo's free health
 * endpoint, so connecting never spends credits. Admin only, enforced by the API.
 */
export function ApolloConnectForm({ connected, onChanged }: ApolloConnectFormProps) {
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);

  async function connect() {
    setBusy(true);
    setMessage(null);
    try {
      const body = await fetchJson<{ status: string }>("/api/gtm/sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey }),
      });
      setMessage({ tone: body.status === "ok" ? "ok" : "error", text: RESULT_TEXT[body.status] ?? RESULT_TEXT.error });
      onChanged();
    } catch (e) {
      setMessage({
        tone: "error",
        text: e instanceof FetchJsonError ? e.message : "Could not reach the server. Nothing was stored.",
      });
    } finally {
      // The key leaves the page as soon as it has been sent, whatever happened.
      setApiKey("");
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    setMessage(null);
    try {
      await fetchJson("/api/gtm/sources", { method: "DELETE" });
      setMessage({ tone: "ok", text: "Apollo is disconnected and its key has been deleted." });
      onChanged();
    } catch (e) {
      setMessage({
        tone: "error",
        text: e instanceof FetchJsonError ? e.message : "Could not reach the server. Apollo is still connected.",
      });
    } finally {
      setConfirmingDisconnect(false);
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 border-t border-border pt-3">
      <Label htmlFor="apollo-key">{connected ? "Replace the Apollo API key" : "Apollo API key"}</Label>
      <div className="flex flex-wrap gap-2">
        <Input
          id="apollo-key"
          type="password"
          autoComplete="off"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder="Paste the key from Apollo → Settings → API Keys"
          className="min-w-[16rem] flex-1"
        />
        <Button type="button" size="sm" onClick={connect} disabled={busy || !apiKey.trim()}>
          {connected ? "Verify and replace" : "Verify and connect"}
        </Button>
        {connected &&
          (confirmingDisconnect ? (
            <Button type="button" size="sm" variant="outline" onClick={disconnect} disabled={busy}>
              Confirm: delete the key
            </Button>
          ) : (
            <Button type="button" size="sm" variant="outline" onClick={() => setConfirmingDisconnect(true)} disabled={busy}>
              Disconnect
            </Button>
          ))}
      </div>
      <p className="text-xs text-foreground-secondary">
        Checking the key calls Apollo&apos;s free health endpoint, so connecting uses no credits. Only admins can change it.
      </p>
      {message && (
        <p role={message.tone === "error" ? "alert" : "status"} className={`text-xs ${message.tone === "ok" ? "text-success" : "text-danger"}`}>
          {message.text}
        </p>
      )}
    </div>
  );
}
