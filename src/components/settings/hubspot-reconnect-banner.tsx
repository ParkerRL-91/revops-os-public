"use client";

import { useEffect, useState } from "react";
import { signIn } from "next-auth/react";
import { Button } from "@/components/ui/button";
import { fetchJson } from "@/lib/fetch-json";

type ScopeStatus = { granted: string[]; recorded: boolean; missing: string[]; reconnectRequired: boolean };

export function HubSpotReconnectBanner({ callbackUrl = "/settings" }: { callbackUrl?: string }) {
  const [status, setStatus] = useState<ScopeStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchJson<ScopeStatus>("/api/settings/hubspot-scopes")
      .then((s) => !cancelled && setStatus(s))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, []);

  if (error) {
    return (
      <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
        RevOps OS could not check which HubSpot permissions this workspace has granted: {error}
      </div>
    );
  }
  if (!status || !status.reconnectRequired) return null;

  return (
    <div role="status" className="flex flex-col gap-3 rounded-md border border-amber-500/40 bg-amber-500/5 p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
      <div className="space-y-1">
        <p className="font-medium">
          Quoting needs HubSpot permissions that this workspace has not granted yet.
        </p>
        <p className="text-muted-foreground">
          {status.recorded
            ? `Reconnect HubSpot to grant the missing permissions: ${status.missing.join(", ")}.`
            : "RevOps OS has not recorded which permissions HubSpot granted, so reconnect HubSpot once to record them."}
        </p>
      </div>
      <Button onClick={() => signIn("hubspot", { callbackUrl })}>Reconnect HubSpot to grant permissions</Button>
    </div>
  );
}
