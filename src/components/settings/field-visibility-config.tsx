"use client";

import { useEffect, useState, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Plus, Trash2, Check } from "lucide-react";
import type { CrmSchema } from "@/app/api/schema/route";

type VisibilityRole = "viewer" | "manager" | "admin";

interface Rule {
  key: string; // "{objectType}.{field}"
  role: VisibilityRole;
}

export function FieldVisibilityConfig() {
  const [schema, setSchema] = useState<CrmSchema | null>(null);
  const [rules, setRules] = useState<Rule[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [objectType, setObjectType] = useState("deals");
  const [field, setField] = useState("");
  const [role, setRole] = useState<VisibilityRole>("manager");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [schemaRes, configRes] = await Promise.all([
        fetch("/api/schema"),
        fetch("/api/settings/field-visibility"),
      ]);
      if (schemaRes.ok) setSchema(await schemaRes.json());
      if (configRes.ok) {
        const data = await configRes.json();
        const config = (data.fieldVisibility ?? {}) as Record<string, VisibilityRole>;
        setRules(Object.entries(config).map(([key, role]) => ({ key, role })));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const availableFields = schema?.properties[objectType] ?? [];

  const handleAdd = () => {
    if (!field) return;
    const key = `${objectType}.${field}`;
    setRules((prev) => [...prev.filter((r) => r.key !== key), { key, role }]);
    setField("");
  };

  const handleRemove = (key: string) => {
    setRules((prev) => prev.filter((r) => r.key !== key));
  };

  const handleSave = async () => {
    setSaving(true);
    setSaved(false);
    try {
      const fieldVisibility = Object.fromEntries(rules.map((r) => [r.key, r.role]));
      const res = await fetch("/api/settings/field-visibility", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fieldVisibility }),
      });
      if (res.ok) {
        setSaved(true);
        setTimeout(() => setSaved(false), 2000);
      }
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <p className="text-sm text-muted-foreground">Loading field visibility rules...</p>;
  }

  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <select
          value={objectType}
          onChange={(e) => {
            setObjectType(e.target.value);
            setField("");
          }}
          className="rounded-md border border-border bg-background px-2 py-1.5 text-sm"
        >
          {(schema?.objectTypes ?? ["deals", "contacts", "companies", "tickets", "line_items"]).map((ot) => (
            <option key={ot} value={ot}>
              {ot}
            </option>
          ))}
        </select>
        <select
          value={field}
          onChange={(e) => setField(e.target.value)}
          className="flex-1 rounded-md border border-border bg-background px-2 py-1.5 text-sm"
        >
          <option value="">Select a field...</option>
          {availableFields.map((f) => (
            <option key={f.name} value={f.name}>
              {f.label} ({f.name})
            </option>
          ))}
        </select>
        <select
          value={role}
          onChange={(e) => setRole(e.target.value as VisibilityRole)}
          className="rounded-md border border-border bg-background px-2 py-1.5 text-sm"
        >
          <option value="manager">Manager + Admin only</option>
          <option value="admin">Admin only</option>
        </select>
        <Button size="sm" onClick={handleAdd} disabled={!field}>
          <Plus className="h-3 w-3 mr-1" /> Add rule
        </Button>
      </div>

      {rules.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No field restrictions configured. All fields are visible to every role.
        </p>
      ) : (
        <div className="space-y-2">
          {rules.map((rule) => {
            const [ot, ...rest] = rule.key.split(".");
            const fieldName = rest.join(".");
            return (
              <div
                key={rule.key}
                className="flex items-center justify-between rounded-md border border-border p-2.5"
              >
                <div className="text-sm">
                  <span className="font-mono text-xs text-muted-foreground">{ot}.</span>
                  <span className="font-medium">{fieldName}</span>
                  <span className="ml-2 text-xs text-muted-foreground">
                    — {rule.role === "admin" ? "admin only" : "manager + admin only"}
                  </span>
                </div>
                <Button size="sm" variant="ghost" onClick={() => handleRemove(rule.key)}>
                  <Trash2 className="h-3 w-3 text-red-500" />
                </Button>
              </div>
            );
          })}
        </div>
      )}

      <Button size="sm" onClick={handleSave} disabled={saving}>
        {saved ? (
          <>
            <Check className="h-3 w-3 mr-1" /> Saved
          </>
        ) : saving ? (
          "Saving..."
        ) : (
          "Save rules"
        )}
      </Button>
    </div>
  );
}
