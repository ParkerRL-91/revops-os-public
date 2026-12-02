"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Zap } from "lucide-react";

export default function LoginForm() {
  const router = useRouter();

  useEffect(() => {
    // Auto-redirect to dashboard — HubSpot connection is handled in Settings
    router.replace("/pipeline");
  }, [router]);

  return (
    <div className="flex min-h-full items-center justify-center bg-background-secondary">
      <div className="w-full max-w-md space-y-8 rounded-2xl border border-border bg-surface p-10 shadow-sm">
        <div className="text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-xl bg-accent">
            <Zap className="h-7 w-7 text-white" />
          </div>
          <h1 className="mt-4 text-2xl font-bold text-foreground">RevOps OS</h1>
          <p className="mt-2 text-sm text-foreground-secondary">Redirecting to dashboard...</p>
        </div>
      </div>
    </div>
  );
}
