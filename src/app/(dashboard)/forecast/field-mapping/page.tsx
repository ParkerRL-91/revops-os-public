"use client";

import { useState, useEffect, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ArrowLeft, Check, AlertTriangle, Wand2, Save, ChevronDown } from "lucide-react";
import Link from "next/link";
import { MODEL_FIELDS, FIELD_CATEGORIES, type ModelFieldKey } from "@/lib/forecast/types";

interface FieldMapping {
  modelField: string;
  crmObjectType: string;
  crmPropertyName: string;
  transformExpression?: string;
}

interface EffectiveFieldMapping extends FieldMapping {
  isDefault: boolean;
}

interface Validation {
  isComplete: boolean;
  missingRequired: string[];
  totalMapped: number;
  totalRequired: number;
}

export default function FieldMappingPage() {
  const [mappings, setMappings] = useState<Map<string, FieldMapping>>(new Map());
  const [effectiveMappings, setEffectiveMappings] = useState<Map<string, EffectiveFieldMapping>>(new Map());
  const [availableFields, setAvailableFields] = useState<Record<string, string[]>>({});
  const [validation, setValidation] = useState<Validation | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [expandedTransform, setExpandedTransform] = useState<string | null>(null);

  // Load current mappings + available fields
  useEffect(() => {
    Promise.all([
      fetch("/api/forecast/field-mappings").then((r) => r.json()),
      fetch("/api/forecast/available-fields").then((r) => r.json()),
    ]).then(([mappingData, fieldsData]) => {
      const map = new Map<string, FieldMapping>();
      for (const m of mappingData.mappings || []) {
        map.set(m.modelField, m);
      }
      const effectiveMap = new Map<string, EffectiveFieldMapping>();
      for (const m of mappingData.effectiveMappings || []) {
        effectiveMap.set(m.modelField, m);
      }
      setMappings(map);
      setEffectiveMappings(effectiveMap);
      setValidation(mappingData.validation);
      setAvailableFields(fieldsData.fields || {});
      setLoading(false);
    }).catch(() => setLoading(false));
  }, []);

  const handleFieldChange = (modelField: string, crmPropertyName: string) => {
    const fieldDef = MODEL_FIELDS[modelField as ModelFieldKey];
    const newMappings = new Map(mappings);

    if (!crmPropertyName) {
      newMappings.delete(modelField);
    } else {
      newMappings.set(modelField, {
        modelField,
        crmObjectType: fieldDef.objectType,
        crmPropertyName,
        transformExpression: mappings.get(modelField)?.transformExpression,
      });
    }

    setMappings(newMappings);
    setSaved(false);
  };

  const handleTransformChange = (modelField: string, expr: string) => {
    const existing = mappings.get(modelField);
    if (!existing) return;
    const newMappings = new Map(mappings);
    newMappings.set(modelField, { ...existing, transformExpression: expr || undefined });
    setMappings(newMappings);
    setSaved(false);
  };

  const autoDetect = () => {
    const newMappings = new Map(mappings);

    for (const [key, fieldDef] of Object.entries(MODEL_FIELDS)) {
      if (newMappings.has(key)) continue; // Don't overwrite existing
      if (!fieldDef.defaultProperty) continue;

      const available = availableFields[fieldDef.objectType] || [];
      if (available.includes(fieldDef.defaultProperty)) {
        newMappings.set(key, {
          modelField: key,
          crmObjectType: fieldDef.objectType,
          crmPropertyName: fieldDef.defaultProperty,
        });
      }
    }

    setMappings(newMappings);
    setSaved(false);
  };

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch("/api/forecast/field-mappings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mappings: Array.from(mappings.values()),
        }),
      });
      const data = await res.json();
      if (res.ok) {
        const effectiveMap = new Map<string, EffectiveFieldMapping>();
        for (const m of data.effectiveMappings || []) {
          effectiveMap.set(m.modelField, m);
        }
        setEffectiveMappings(effectiveMap);
        setValidation(data.validation);
        setSaved(true);
      }
    } catch (e) {
      console.error("Failed to save:", e);
    } finally {
      setSaving(false);
    }
  };

  const defaultedCount = Array.from(effectiveMappings.values()).filter((m) => m.isDefault).length;

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="animate-pulse text-sm text-foreground-muted">Loading field mappings...</div>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex items-center gap-4">
        <Link href="/forecast" className="text-foreground-muted hover:text-foreground-secondary">
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-foreground">Field Mapping</h1>
          <p className="text-sm text-foreground-secondary">
            Map your CRM fields to the forecast model inputs
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={autoDetect} className="gap-2">
            <Wand2 className="h-4 w-4" />
            Auto-Detect
          </Button>
          <Button onClick={save} disabled={saving} className="gap-2">
            {saving ? (
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
            ) : saved ? (
              <Check className="h-4 w-4" />
            ) : (
              <Save className="h-4 w-4" />
            )}
            {saved ? "Saved" : "Save Mappings"}
          </Button>
        </div>
      </div>

      {/* Validation banner */}
      {validation && (
        <div
          className={`flex items-center gap-3 rounded-lg p-4 ${
            validation.isComplete
              ? "bg-success-muted border border-success-muted"
              : "bg-warning-muted border border-warning-muted"
          }`}
        >
          {validation.isComplete ? (
            <Check className="h-5 w-5 text-success shrink-0" />
          ) : (
            <AlertTriangle className="h-5 w-5 text-warning shrink-0" />
          )}
          <div className="flex-1 text-sm">
            {validation.isComplete ? (
              <span className="text-success">
                All required fields resolve ({validation.totalMapped} total —{" "}
                {defaultedCount > 0
                  ? `${validation.totalMapped - defaultedCount} explicitly mapped, ${defaultedCount} using HubSpot defaults`
                  : "all explicitly mapped"}
                )
              </span>
            ) : (
              <span className="text-warning">
                {validation.missingRequired.length} required field{validation.missingRequired.length !== 1 ? "s" : ""} unmapped:{" "}
                {validation.missingRequired.map((f) => MODEL_FIELDS[f as ModelFieldKey]?.label || f).join(", ")}
              </span>
            )}
          </div>
          <Badge variant={validation.isComplete ? "default" : "secondary"}>
            {validation.totalMapped} / {Object.keys(MODEL_FIELDS).length}
          </Badge>
        </div>
      )}

      {/* Field mapping categories */}
      {Object.entries(FIELD_CATEGORIES).map(([category, fieldKeys]) => (
        <Card key={category}>
          <CardHeader>
            <CardTitle className="text-base">{category}</CardTitle>
            <CardDescription>
              {category === "Deal Properties"
                ? "Map your HubSpot deal fields"
                : category === "Line Item Properties"
                ? "Map line item fields for billing and product type"
                : "Map company-level fields"}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {fieldKeys.map((fieldKey) => {
                const field = MODEL_FIELDS[fieldKey as ModelFieldKey];
                const mapping = mappings.get(fieldKey);
                const effective = effectiveMappings.get(fieldKey);
                const available = availableFields[field.objectType] || [];
                const isMapped = !!mapping;
                const isUsingDefault = !isMapped && !!effective?.isDefault;

                return (
                  <div key={fieldKey} className="space-y-1">
                    <div className="flex items-center gap-3">
                      {/* Status indicator: explicit (success), using default (info), unmapped (danger/muted) */}
                      <div
                        className={`h-2 w-2 rounded-full shrink-0 ${
                          isMapped
                            ? "bg-success"
                            : isUsingDefault
                            ? "bg-accent"
                            : field.required
                            ? "bg-danger"
                            : "bg-foreground-muted"
                        }`}
                        title={
                          isMapped
                            ? "Explicitly mapped"
                            : isUsingDefault
                            ? `Using HubSpot default: ${effective!.crmPropertyName}`
                            : "Unmapped"
                        }
                      />

                      {/* Model field label */}
                      <div className="w-56 shrink-0">
                        <span className="text-sm font-medium text-foreground-secondary">
                          {field.label}
                        </span>
                        {field.required && (
                          <span className="ml-1 text-xs text-danger">*</span>
                        )}
                      </div>

                      {/* Arrow */}
                      <span className="text-foreground-muted text-xs shrink-0">→</span>

                      {/* CRM field selector */}
                      <select
                        value={mapping?.crmPropertyName || ""}
                        onChange={(e) => handleFieldChange(fieldKey, e.target.value)}
                        className="flex-1 rounded-md border border-border px-3 py-1.5 text-sm bg-surface focus:border-accent focus:ring-1 focus:ring-ring"
                      >
                        <option value="">
                          {isUsingDefault
                            ? `— Using default: ${effective!.crmPropertyName} —`
                            : "— Select CRM field —"}
                        </option>
                        {available.map((prop) => (
                          <option key={prop} value={prop}>
                            {prop}
                          </option>
                        ))}
                      </select>

                      {isUsingDefault && (
                        <span className="text-xs text-accent shrink-0">using default</span>
                      )}

                      {/* Transform toggle */}
                      {isMapped && (
                        <button
                          onClick={() =>
                            setExpandedTransform(
                              expandedTransform === fieldKey ? null : fieldKey
                            )
                          }
                          className="text-xs text-foreground-muted hover:text-foreground-secondary"
                          title="Add transform expression"
                        >
                          <ChevronDown
                            className={`h-4 w-4 transition-transform ${
                              expandedTransform === fieldKey ? "rotate-180" : ""
                            }`}
                          />
                        </button>
                      )}
                    </div>

                    {/* Transform expression */}
                    {expandedTransform === fieldKey && isMapped && (
                      <div className="ml-[calc(0.5rem+8px+14rem+1.25rem)] flex items-center gap-2">
                        <span className="text-xs text-foreground-muted shrink-0">Transform:</span>
                        <input
                          type="text"
                          value={mapping?.transformExpression || ""}
                          onChange={(e) => handleTransformChange(fieldKey, e.target.value)}
                          placeholder='e.g. Number(value) / 12'
                          className="flex-1 rounded-md border border-border px-2 py-1 text-xs font-mono bg-background-secondary focus:border-accent focus:ring-1 focus:ring-ring"
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      ))}

      {/* Sample data preview */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Preview</CardTitle>
          <CardDescription>
            Sample data from your CRM using effective mappings — explicit mappings and HubSpot
            defaults (first 3 deals)
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SamplePreview mappings={effectiveMappings} />
        </CardContent>
      </Card>
    </div>
  );
}

function SamplePreview({ mappings }: { mappings: Map<string, EffectiveFieldMapping> }) {
  const [preview, setPreview] = useState<Record<string, unknown>[] | null>(null);
  const [loading, setLoading] = useState(false);

  const loadPreview = useCallback(async () => {
    if (mappings.size === 0) return;
    setLoading(true);
    try {
      const res = await fetch("/api/crm/query?objectType=deals&limit=3");
      const data = await res.json();
      if (data.data) {
        // Show raw properties resolved through the effective mapping set
        // explicit rows plus MODEL_FIELDS defaults — so the preview
        // matches what the forecast engine actually resolves, not just what
        // the user has explicitly configured.
        const mapped = data.data.slice(0, 3).map((row: Record<string, unknown>) => {
          const result: Record<string, unknown> = {};
          for (const [modelField, mapping] of mappings) {
            const label = MODEL_FIELDS[modelField as ModelFieldKey]?.label || modelField;
            const suffix = mapping.isDefault ? " (default)" : "";
            result[`${label}${suffix}`] = row[mapping.crmPropertyName] ?? "(unmapped)";
          }
          return result;
        });
        setPreview(mapped);
      }
    } catch {
      setPreview(null);
    } finally {
      setLoading(false);
    }
  }, [mappings]);

  if (mappings.size === 0) {
    return <p className="text-sm text-foreground-muted">Map some fields to see a preview</p>;
  }

  if (!preview) {
    return (
      <Button variant="outline" size="sm" onClick={loadPreview} disabled={loading}>
        {loading ? "Loading..." : "Load Preview"}
      </Button>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b">
            {Object.keys(preview[0] || {}).map((key) => (
              <th key={key} className="px-2 py-1 text-left font-medium text-foreground-secondary">
                {key}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {preview.map((row, i) => (
            <tr key={i} className="border-b last:border-0">
              {Object.values(row).map((val, j) => (
                <td key={j} className="px-2 py-1 text-foreground-secondary truncate max-w-[200px]">
                  {String(val ?? "")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
