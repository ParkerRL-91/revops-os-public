"use client";

import { useEffect, useState, useCallback } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Check, Shield } from "lucide-react";

interface RoleViewConfig {
  [role: string]: {
    hiddenPages: string[];
  };
}

const ALL_PAGES = [
  { path: "/pipeline", label: "Pipeline" },
  { path: "/forecast", label: "Forecast" },
  { path: "/analytics", label: "Analytics" },
  { path: "/attribution", label: "Attribution" },
  { path: "/team", label: "Team" },
  { path: "/revenue-intelligence", label: "Rev Intelligence" },
  { path: "/dashboards", label: "Dashboards" },
  { path: "/reports", label: "Reports" },
  { path: "/data-quality", label: "Data Quality" },
  { path: "/recipes", label: "Recipes" },
  { path: "/automation", label: "Automation" },
  { path: "/settings", label: "Settings" },
  { path: "/audit", label: "Audit Log" },
];

const ROLES = ["admin", "manager", "rep", "viewer"];

export function RoleViewsTab() {
  const [config, setConfig] = useState<RoleViewConfig>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    fetch("/api/settings/role-views")
      .then((r) => r.json())
      .then(setConfig)
      .catch(() => {});
  }, []);

  const togglePage = useCallback((role: string, path: string) => {
    setConfig((prev) => {
      const roleConfig = prev[role] || { hiddenPages: [] };
      const hidden = roleConfig.hiddenPages.includes(path)
        ? roleConfig.hiddenPages.filter((p) => p !== path)
        : [...roleConfig.hiddenPages, path];
      return { ...prev, [role]: { hiddenPages: hidden } };
    });
  }, []);

  const handleSave = async () => {
    setSaving(true);
    setSaved(false);
    try {
      await fetch("/api/settings/role-views", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch {
      // silent
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="h-4 w-4" />
            Role-Based Page Visibility
          </CardTitle>
          <CardDescription>
            Configure which pages each role can see in the sidebar navigation.
            Unchecked pages are hidden from that role.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs font-medium text-foreground-secondary uppercase tracking-wide">
                  <th className="px-3 py-2">Page</th>
                  {ROLES.map((role) => (
                    <th key={role} className="px-3 py-2 text-center capitalize">
                      {role}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {ALL_PAGES.map((page) => (
                  <tr key={page.path} className="hover:bg-surface-hover">
                    <td className="px-3 py-2 font-medium text-foreground">
                      {page.label}
                    </td>
                    {ROLES.map((role) => {
                      const isVisible = !(
                        config[role]?.hiddenPages?.includes(page.path) ?? false
                      );
                      return (
                        <td key={role} className="px-3 py-2 text-center">
                          <button
                            onClick={() => togglePage(role, page.path)}
                            className={`inline-flex h-5 w-5 items-center justify-center rounded border transition-colors ${
                              isVisible
                                ? "bg-accent border-accent text-white"
                                : "border-border bg-background hover:border-foreground-muted"
                            }`}
                          >
                            {isVisible && <Check className="h-3 w-3" />}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-4 flex items-center gap-3">
            <Button onClick={handleSave} disabled={saving}>
              {saving ? "Saving..." : saved ? "Saved" : "Save Role Views"}
            </Button>
            {saved && (
              <span className="text-sm text-green-600 dark:text-green-400 flex items-center gap-1">
                <Check className="h-3.5 w-3.5" />
                Role views saved
              </span>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
