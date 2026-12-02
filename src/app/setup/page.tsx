"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Zap, ExternalLink, Eye, EyeOff, CheckCircle2, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function SetupPage() {
  const router = useRouter();
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [status, setStatus] = useState<"idle" | "saving" | "success" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setStatus("saving");
    setErrorMessage("");

    try {
      const res = await fetch("/api/setup/hubspot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId, clientSecret }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to save credentials");
      }

      setStatus("success");
      setTimeout(() => router.push("/login"), 1500);
    } catch (err) {
      setStatus("error");
      setErrorMessage(err instanceof Error ? err.message : "Something went wrong");
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-background-secondary py-12">
      <div className="w-full max-w-lg space-y-8 rounded-2xl border border-border bg-surface p-10 shadow-sm">
        {/* Header */}
        <div className="text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-xl bg-accent">
            <Zap className="h-7 w-7 text-white" />
          </div>
          <h1 className="mt-4 text-2xl font-bold text-foreground">Connect HubSpot</h1>
          <p className="mt-2 text-sm text-foreground-secondary">
            Enter your HubSpot OAuth app credentials to enable sign-in.
          </p>
        </div>

        {/* Instructions */}
        <div className="rounded-lg border border-indigo-100 bg-indigo-50 p-4 text-sm text-indigo-800">
          <p className="font-medium mb-2">How to get your credentials</p>
          <ol className="list-decimal list-inside space-y-1 text-indigo-700">
            <li>
              Go to your{" "}
              <a
                href="https://developers.hubspot.com/beta-docs/guides/apps/public-apps/overview"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium underline underline-offset-2 hover:text-indigo-900"
              >
                HubSpot developer account
                <ExternalLink className="h-3 w-3" />
              </a>
            </li>
            <li>Create a new public app (or use an existing one)</li>
            <li>Under <strong>Auth</strong>, add your redirect URI:
              <code className="ml-1 rounded bg-indigo-100 px-1 py-0.5 text-xs font-mono">
                {typeof window !== "undefined" ? window.location.origin : ""}/api/auth/callback/hubspot
              </code>
            </li>
            <li>Copy your <strong>Client ID</strong> and <strong>Client Secret</strong> below</li>
          </ol>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="clientId">Client ID</Label>
            <Input
              id="clientId"
              type="text"
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              required
              autoComplete="off"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="clientSecret">Client Secret</Label>
            <div className="relative">
              <Input
                id="clientSecret"
                type={showSecret ? "text" : "password"}
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                required
                autoComplete="off"
                className="pr-10"
              />
              <button
                type="button"
                onClick={() => setShowSecret((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-foreground-muted hover:text-foreground-secondary"
                tabIndex={-1}
              >
                {showSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {status === "error" && (
            <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              <AlertCircle className="h-4 w-4 shrink-0" />
              {errorMessage}
            </div>
          )}

          {status === "success" && (
            <div className="flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              Credentials saved! Redirecting to sign in...
            </div>
          )}

          <Button
            type="submit"
            className="w-full bg-accent hover:bg-accent-hover text-white"
            size="lg"
            disabled={status === "saving" || status === "success"}
          >
            {status === "saving" ? "Saving..." : "Save & Continue"}
          </Button>
        </form>

        <p className="text-center text-xs text-foreground-muted">
          Credentials are encrypted at rest and never exposed to the browser.
        </p>
      </div>
    </div>
  );
}
