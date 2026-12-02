"use client";

import { useState, useEffect, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Database,
  Link,
  Columns3,
  Filter,
  BarChart3,
  Clock,
  Save,
  Code,
  Wand2,
  Loader2,
  AlertCircle,
  X,
  Search,
  ChevronDown,
  ChevronRight,
  Plus,
  Trash2,
} from "lucide-react";
import type {
  RecipeConfig,
  RecipeJoin,
  RecipeField,
  FilterGroup,
  FilterRule,
  JoinType,
  AggFunction,
  SqlFunction,
  RecipeSchedule,
  RecipeAggregation,
} from "@/types";
import { SCHEDULE_PRESETS } from "@/lib/recipes/engine";
import { describeCron, previewNextRun, validateCron } from "@/lib/recipes/cron-validation";
import type { SchemaProperty, CrmSchema } from "@/app/api/schema/route";
import {
  NO_VALUE_OPS,
  apiErrorMessages,
  aggregationsFromConfig,
  buildWizardConfig,
  columnsDroppedByAggregation,
  defaultFieldAlias,
  operatorsForType,
  resetValueForControl,
  validateFilterValue,
  valueControlFor,
} from "./wizard-logic";
import { FilterValueInput } from "./filter-value-input";
import { SearchableMultiSelect } from "./searchable-multi-select";

// ─── Constants ───────────────────────────────────────────────────

const STEPS = [
  { label: "Base Object", icon: Database },
  { label: "Joins", icon: Link },
  { label: "Fields", icon: Columns3 },
  { label: "Filters", icon: Filter },
  { label: "Group & Aggregate", icon: BarChart3 },
  { label: "Schedule", icon: Clock },
  { label: "Save", icon: Save },
];

const OBJECT_TYPES = [
  { type: "deals", label: "Deals", icon: "💰" },
  { type: "contacts", label: "Contacts", icon: "👤" },
  { type: "companies", label: "Companies", icon: "🏢" },
  { type: "tickets", label: "Tickets", icon: "🎫" },
  { type: "line_items", label: "Line Items", icon: "📦" },
];

const JOIN_TYPES: { value: JoinType; label: string; sqlLabel: string; description: string }[] = [
  { value: "LEFT", label: "Include all base records", sqlLabel: "LEFT JOIN", description: "Keep every base record even if no match exists in the related object" },
  { value: "INNER", label: "Only matching records", sqlLabel: "INNER JOIN", description: "Only include records that exist in both objects" },
  { value: "RIGHT", label: "Include all related records", sqlLabel: "RIGHT JOIN", description: "Keep every related record even if no match exists in the base object" },
  { value: "FULL", label: "Include everything", sqlLabel: "FULL OUTER JOIN", description: "Keep all records from both objects, matched or not" },
];

/** Hard-coded relationship graph between HubSpot CRM objects. */
interface RelationshipDef {
  target: string;
  label: string;
  description: string;
  useCase: string;
  defaultJoinType: JoinType;
  common: boolean;
}

const RELATIONSHIP_GRAPH: Record<string, RelationshipDef[]> = {
  deals: [
    { target: "companies", label: "Companies", description: "The company associated with each deal", useCase: "Enrich deals with company industry, size, or location", defaultJoinType: "LEFT", common: true },
    { target: "contacts", label: "Contacts", description: "The contacts associated with each deal", useCase: "See who is involved in each deal (buyer, decision-maker)", defaultJoinType: "LEFT", common: true },
    { target: "line_items", label: "Line Items", description: "Products/services attached to each deal", useCase: "Break down deal revenue by product, term, or billing period", defaultJoinType: "LEFT", common: true },
    { target: "tickets", label: "Tickets", description: "Support tickets linked to deals", useCase: "Correlate deal health with open support issues", defaultJoinType: "LEFT", common: false },
  ],
  contacts: [
    { target: "companies", label: "Companies", description: "The company each contact belongs to", useCase: "Enrich contacts with company data (industry, revenue)", defaultJoinType: "LEFT", common: true },
    { target: "deals", label: "Deals", description: "Deals associated with each contact", useCase: "See pipeline involvement per contact", defaultJoinType: "LEFT", common: true },
    { target: "tickets", label: "Tickets", description: "Support tickets filed by each contact", useCase: "View support history alongside contact data", defaultJoinType: "LEFT", common: false },
  ],
  companies: [
    { target: "deals", label: "Deals", description: "Deals associated with each company", useCase: "Analyze pipeline or revenue per company", defaultJoinType: "LEFT", common: true },
    { target: "contacts", label: "Contacts", description: "People at each company", useCase: "List stakeholders or headcount per company", defaultJoinType: "LEFT", common: true },
    { target: "tickets", label: "Tickets", description: "Support tickets for each company", useCase: "Measure support burden by account", defaultJoinType: "LEFT", common: false },
  ],
  line_items: [
    { target: "deals", label: "Deals", description: "The deal each line item belongs to", useCase: "Attach deal stage, owner, or close date to each product line", defaultJoinType: "LEFT", common: true },
  ],
  tickets: [
    { target: "contacts", label: "Contacts", description: "The contact who filed the ticket", useCase: "See who submitted each ticket", defaultJoinType: "LEFT", common: true },
    { target: "companies", label: "Companies", description: "The company the ticket is associated with", useCase: "Track support volume by account", defaultJoinType: "LEFT", common: true },
    { target: "deals", label: "Deals", description: "Deals linked to tickets", useCase: "Correlate support issues with revenue at risk", defaultJoinType: "LEFT", common: false },
  ],
};

const SQL_FUNCTIONS: { category: string; functions: { value: SqlFunction; label: string; description: string }[] }[] = [
  {
    category: "Numeric",
    functions: [
      { value: "ROUND", label: "ROUND", description: "Round to N decimal places" },
      { value: "FLOOR", label: "FLOOR", description: "Round down" },
      { value: "CEIL", label: "CEIL", description: "Round up" },
      { value: "ABS", label: "ABS", description: "Absolute value" },
      { value: "GREATEST", label: "GREATEST", description: "Largest of values" },
      { value: "LEAST", label: "LEAST", description: "Smallest of values" },
    ],
  },
  {
    category: "Text",
    functions: [
      { value: "UPPER", label: "UPPER", description: "Convert to uppercase" },
      { value: "LOWER", label: "LOWER", description: "Convert to lowercase" },
      { value: "TRIM", label: "TRIM", description: "Remove whitespace" },
      { value: "CONCAT", label: "CONCAT", description: "Combine text values" },
      { value: "SUBSTRING", label: "SUBSTRING", description: "Extract part of text" },
      { value: "REPLACE", label: "REPLACE", description: "Find and replace text" },
      { value: "LENGTH", label: "LENGTH", description: "Character count" },
    ],
  },
  {
    category: "Date",
    functions: [
      { value: "DATE_TRUNC", label: "DATE_TRUNC", description: "Truncate to period (month, quarter, year)" },
      { value: "DATE_PART", label: "DATE_PART", description: "Extract part (year, month, day)" },
      { value: "DATE_DIFF", label: "DATE_DIFF", description: "Days between dates" },
      { value: "AGE", label: "AGE", description: "Time elapsed since date" },
      { value: "TO_CHAR", label: "TO_CHAR", description: "Format date as text" },
    ],
  },
  {
    category: "Logic",
    functions: [
      { value: "COALESCE", label: "COALESCE", description: "First non-null value" },
      { value: "NULLIF", label: "NULLIF", description: "Return NULL if equal" },
      { value: "CASE_WHEN", label: "CASE WHEN", description: "Conditional logic" },
      { value: "CAST", label: "CAST", description: "Convert data type" },
    ],
  },
];

const AGG_FUNCTIONS: { value: AggFunction; label: string }[] = [
  { value: "SUM", label: "Sum" },
  { value: "COUNT", label: "Count" },
  { value: "COUNT_DISTINCT", label: "Count Distinct" },
  { value: "AVG", label: "Average" },
  { value: "MIN", label: "Min" },
  { value: "MAX", label: "Max" },
  { value: "MEDIAN", label: "Median" },
  { value: "STDDEV", label: "Std Deviation" },
  { value: "PERCENTILE_90", label: "90th Percentile" },
];

// ─── Schema Hook ─────────────────────────────────────────────────

function useSchema() {
  const [schema, setSchema] = useState<CrmSchema | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function fetchSchema() {
      try {
        const res = await fetch("/api/schema");
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(apiErrorMessages(body, `Failed to load schema (HTTP ${res.status})`).join("; "));
        }
        const data: CrmSchema = await res.json();
        if (!cancelled) {
          setSchema(data);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Unknown error");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    fetchSchema();
    return () => {
      cancelled = true;
    };
  }, []);

  return { schema, loading, error };
}

// FilterRule.value is declared scalar in src/types; multi-select filters store an array, which the config schema and engine accept.
const asRuleValue = (v: string | string[]) => v as unknown as FilterRule["value"];

function collectFilterRules(group: FilterGroup): FilterRule[] {
  return group.rules.flatMap((r) =>
    "rules" in r ? collectFilterRules(r as FilterGroup) : [r as FilterRule]
  );
}

// ─── Helper: get properties for an object from schema ────────────

function getSchemaProperties(
  schema: CrmSchema | null,
  objectType: string
): SchemaProperty[] {
  if (!schema) return [];
  return schema.properties[objectType] ?? [];
}

function getPropertyType(
  schema: CrmSchema | null,
  objectType: string,
  propertyName: string
): string {
  const props = getSchemaProperties(schema, objectType);
  const prop = props.find((p) => p.name === propertyName);
  return prop?.type ?? "string";
}

function getOperatorsForField(
  schema: CrmSchema | null,
  fieldKey: string
): { value: string; label: string }[] {
  const [objectType, propertyName] = fieldKey.split(".");
  const type = getPropertyType(schema, objectType, propertyName);
  return operatorsForType(type);
}

// ─── Component ───────────────────────────────────────────────────

interface RecipeWizardProps {
  onSave?: (config: RecipeConfig, name: string, description: string) => void;
  onCancel?: () => void;
  /** Edit mode: pre-populate the wizard from an existing recipe's config. */
  initialConfig?: RecipeConfig | null;
  initialName?: string;
  initialDescription?: string;
  /** Raw SQL is admin-only on the server (387); only admins get the SQL Mode toggle. */
  canUseSqlMode?: boolean;
}

export function RecipeWizard({
  onSave,
  onCancel,
  initialConfig,
  initialName,
  initialDescription,
  canUseSqlMode = false,
}: RecipeWizardProps) {
  const { schema, loading: schemaLoading, error: schemaError } = useSchema();

  const [step, setStep] = useState(0);
  const [baseObject, setBaseObject] = useState(initialConfig?.baseObject ?? "");
  const [joins, setJoins] = useState<RecipeJoin[]>(initialConfig?.joins ?? []);
  const [selectedFields, setSelectedFields] = useState<RecipeField[]>(initialConfig?.fields ?? []);
  const [filters, setFilters] = useState<FilterGroup>(initialConfig?.filters ?? { operator: "AND", rules: [] });
  const [groupBy, setGroupBy] = useState<string[]>(initialConfig?.groupBy ?? []);
  const [aggregations, setAggregations] = useState<RecipeAggregation[]>(() =>
    aggregationsFromConfig(initialConfig)
  );
  const [confirmAggregateSwitch, setConfirmAggregateSwitch] = useState(false);
  const [schedule, setSchedule] = useState<RecipeSchedule | null>(initialConfig?.schedule ?? null);
  const [customCron, setCustomCron] = useState<string>(() => {
    const c = initialConfig?.schedule?.cron;
    return c && !SCHEDULE_PRESETS.some((p) => p.cron === c) ? c : "";
  });
  const [recipeName, setRecipeName] = useState(initialName ?? "");
  const [recipeDescription, setRecipeDescription] = useState(initialDescription ?? "");
  const [sqlMode, setSqlMode] = useState(initialConfig?.sqlMode ?? false);
  const [rawSql, setRawSql] = useState(initialConfig?.rawSql ?? "");
  const [validating, setValidating] = useState(false);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [validationWarnings, setValidationWarnings] = useState<string[]>([]);
  const [validationRowPreview, setValidationRowPreview] = useState<number | null>(null);
  const [validationSample, setValidationSample] = useState<{ rows: Record<string, unknown>[]; truncated: boolean }>({
    rows: [],
    truncated: false,
  });

  // Field search filter per object section
  const [fieldSearch, setFieldSearch] = useState<Record<string, string>>({});
  // Collapsed sections in field picker
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});

  const availableJoinObjects = OBJECT_TYPES.filter(
    (o) => o.type !== baseObject
  );

  /** All schema properties across base + joined objects, for filters/group-by */
  const allSchemaFields = [
    ...getSchemaProperties(schema, baseObject).map((p) => ({
      ...p,
      object: baseObject,
    })),
    ...joins.flatMap((j) =>
      getSchemaProperties(schema, j.object).map((p) => ({
        ...p,
        object: j.object,
      }))
    ),
  ];

  // ─── Field toggling ──────────────────────────────────────────

  function toggleField(object: string, property: string, label: string) {
    const exists = selectedFields.find(
      (f) => f.object === object && f.property === property
    );
    if (exists) {
      setSelectedFields(
        selectedFields.filter(
          (f) => !(f.object === object && f.property === property)
        )
      );
    } else {
      const alias = defaultFieldAlias({
        object,
        property,
        label,
        baseObject,
        taken: selectedFields.map((f) => f.alias ?? ""),
      });
      setSelectedFields([
        ...selectedFields,
        { object, property, alias, sqlFunction: null },
      ]);
    }
  }

  function selectAllFields(objectType: string) {
    const props = getSchemaProperties(schema, objectType);
    const taken = selectedFields.map((f) => f.alias ?? "");
    const newFields: RecipeField[] = [];
    for (const p of props) {
      if (selectedFields.find((f) => f.object === objectType && f.property === p.name)) continue;
      const alias = defaultFieldAlias({
        object: objectType,
        property: p.name,
        label: p.label,
        baseObject,
        taken,
      });
      taken.push(alias);
      newFields.push({ object: objectType, property: p.name, alias, sqlFunction: null });
    }
    setSelectedFields([...selectedFields, ...newFields]);
  }

  function deselectAllFields(objectType: string) {
    setSelectedFields(
      selectedFields.filter((f) => f.object !== objectType)
    );
  }

  // ─── Joins ───────────────────────────────────────────────────

  function addJoin(objectType: string) {
    const rel = (RELATIONSHIP_GRAPH[baseObject] ?? []).find((r) => r.target === objectType);
    setJoins([
      ...joins,
      {
        object: objectType,
        via: "associations",
        joinType: rel?.defaultJoinType ?? "LEFT",
      },
    ]);
  }

  function removeJoin(index: number) {
    const removed = joins[index];
    setJoins(joins.filter((_, i) => i !== index));
    setSelectedFields(
      selectedFields.filter((f) => f.object !== removed.object)
    );
  }

  function updateJoinType(index: number, joinType: JoinType) {
    const updated = [...joins];
    updated[index] = { ...updated[index], joinType };
    setJoins(updated);
  }

  function updateJoinVia(index: number, via: string) {
    const updated = [...joins];
    updated[index] = { ...updated[index], via };
    setJoins(updated);
  }

  /**
   * Return schema properties on `objectType` that look like ID fields
   * name ends in _id or _ids, or contains "associated".
   * Used to auto-suggest field-mapping candidates.
   */
  function getIdFieldCandidates(objectType: string): { name: string; label: string }[] {
    const props = getSchemaProperties(schema, objectType);
    return props.filter((p) => {
      const n = p.name.toLowerCase();
      return n.endsWith("_id") || n.endsWith("_ids") || n.includes("associated");
    });
  }

  // ─── Filters ─────────────────────────────────────────────────

  function addFilterRule() {
    const defaultField = allSchemaFields.length > 0
      ? `${allSchemaFields[0].object}.${allSchemaFields[0].name}`
      : "";
    const defaultOps = getOperatorsForField(schema, defaultField);
    const newRule: FilterRule = {
      field: defaultField,
      op: defaultOps[0]?.value ?? "eq",
      value: "",
    };
    setFilters({ ...filters, rules: [...filters.rules, newRule] });
  }

  function addNestedGroup() {
    const nestedGroup: FilterGroup = { operator: "AND", rules: [] };
    setFilters({ ...filters, rules: [...filters.rules, nestedGroup] });
  }

  function updateFilterRule(index: number, updates: Partial<FilterRule>) {
    const updatedRules = [...filters.rules];
    const existing = updatedRules[index];
    if ("field" in existing) {
      updatedRules[index] = { ...existing, ...updates } as FilterRule;
      setFilters({ ...filters, rules: updatedRules });
    }
  }

  function removeFilterRule(index: number) {
    setFilters({
      ...filters,
      rules: filters.rules.filter((_, i) => i !== index),
    });
  }

  function updateNestedGroup(index: number, nestedGroup: FilterGroup) {
    const updatedRules = [...filters.rules];
    updatedRules[index] = nestedGroup;
    setFilters({ ...filters, rules: updatedRules });
  }

  function addNestedRule(groupIndex: number) {
    const group = filters.rules[groupIndex] as FilterGroup;
    const defaultField = allSchemaFields.length > 0
      ? `${allSchemaFields[0].object}.${allSchemaFields[0].name}`
      : "";
    const defaultOps = getOperatorsForField(schema, defaultField);
    const newRule: FilterRule = {
      field: defaultField,
      op: defaultOps[0]?.value ?? "eq",
      value: "",
    };
    updateNestedGroup(groupIndex, {
      ...group,
      rules: [...group.rules, newRule],
    });
  }

  function updateNestedRule(
    groupIndex: number,
    ruleIndex: number,
    updates: Partial<FilterRule>
  ) {
    const group = filters.rules[groupIndex] as FilterGroup;
    const updatedRules = [...group.rules];
    const existing = updatedRules[ruleIndex];
    if ("field" in existing) {
      updatedRules[ruleIndex] = { ...existing, ...updates } as FilterRule;
      updateNestedGroup(groupIndex, { ...group, rules: updatedRules });
    }
  }

  function removeNestedRule(groupIndex: number, ruleIndex: number) {
    const group = filters.rules[groupIndex] as FilterGroup;
    updateNestedGroup(groupIndex, {
      ...group,
      rules: group.rules.filter((_, i) => i !== ruleIndex),
    });
  }

  // ─── Aggregations ────────────────────────────────────────────

  function addAggregation() {
    setAggregations([
      ...aggregations,
      { field: "", function: "COUNT", alias: "" },
    ]);
  }

  // ─── Config completeness gating (R-U4) ───────────────────────
  // The engine rejects (and previously 500'd on) aggregation rows with an empty
  // field or alias and selected field rows with an empty alias. Block Next/Save
  // on those states so the wizard can never produce a config the API rejects.
  const incompleteAggregations = aggregations.some(
    (a) =>
      a.alias.trim() === "" ||
      // COUNT counts rows and ignores its field; every other agg needs one.
      (a.function !== "COUNT" && a.field.trim() === "")
  );
  const fieldsMissingAlias = selectedFields.some(
    (f) => (f.alias ?? "").trim() === ""
  );
  const invalidFilterRule = collectFilterRules(filters).find((r) => {
    if (!r.field) return false;
    const [object, property] = r.field.split(".");
    const control = valueControlFor(getPropertyType(schema, object, property), r.op);
    return validateFilterValue(control, r.value) !== null;
  });
  const gatingMessage = incompleteAggregations
    ? "Give every aggregation an output name (and a field for non-Count aggregations) before continuing."
    : fieldsMissingAlias
    ? "Give every selected field a column alias before continuing."
    : invalidFilterRule
    ? `Fix the value of the filter on ${invalidFilterRule.field} before continuing.`
    : null;
  const droppedColumns = columnsDroppedByAggregation(selectedFields, groupBy);

  function requestAddAggregation() {
    if (aggregations.length === 0 && droppedColumns.length > 0) {
      setConfirmAggregateSwitch(true);
      return;
    }
    addAggregation();
  }
  const configIncomplete = !sqlMode && gatingMessage !== null;
  const scheduleInvalid = !!schedule?.cron && !validateCron(schedule.cron).ok;

  // ─── Save ────────────────────────────────────────────────────

  function buildConfig(): RecipeConfig {
    return buildWizardConfig(initialConfig, {
      baseObject,
      joins,
      fields: selectedFields,
      filters,
      groupBy,
      aggregations,
      schedule,
      sqlMode,
      rawSql,
    });
  }

  async function handleValidate() {
    setValidating(true);
    setValidationErrors([]);
    setValidationWarnings([]);
    setValidationRowPreview(null);
    setValidationSample({ rows: [], truncated: false });
    try {
      const res = await fetch("/api/recipes/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config: buildConfig() }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const errors = apiErrorMessages(body, `Validation failed (HTTP ${res.status}). Please try again.`);
        setValidationErrors(errors);
        return { valid: false, errors, warnings: [] };
      }
      const result = await res.json();
      setValidationErrors(result.errors ?? []);
      setValidationWarnings(result.warnings ?? []);
      setValidationRowPreview(result.rowPreview ?? null);
      setValidationSample({
        rows: Array.isArray(result.sampleRows) ? result.sampleRows : [],
        truncated: result.sampleTruncated === true,
      });
      return result;
    } catch {
      setValidationErrors(["Failed to validate recipe. Please try again."]);
      return { valid: false, errors: ["Validation failed"], warnings: [] };
    } finally {
      setValidating(false);
    }
  }

  async function handleSave() {
    // Validate first
    const result = await handleValidate();
    if (!result.valid) return; // Block save on errors

    // Warnings are advisory — proceed with save
    const config = buildConfig();
    onSave?.(config, recipeName, recipeDescription);
  }

  // ─── Filter rule renderer ───────────────────────────────────

  function renderFilterRule(
    rule: FilterRule,
    onUpdate: (updates: Partial<FilterRule>) => void,
    onRemove: () => void
  ) {
    const operators = getOperatorsForField(schema, rule.field);
    const [ruleObject, ruleProperty] = rule.field.split(".");
    const fieldType = getPropertyType(schema, ruleObject, ruleProperty);
    const hideValue = NO_VALUE_OPS.has(rule.op);

    return (
      <div className="flex items-center gap-2">
        {/* Field picker */}
        <select
          value={rule.field}
          onChange={(e) => {
            const newField = e.target.value;
            const newOps = getOperatorsForField(schema, newField);
            const currentOpValid = newOps.some((o) => o.value === rule.op);
            const newOp = currentOpValid ? rule.op : newOps[0]?.value ?? "eq";
            const [newObject, newProperty] = newField.split(".");
            const newControl = valueControlFor(getPropertyType(schema, newObject, newProperty), newOp);
            onUpdate({
              field: newField,
              op: newOp,
              value: asRuleValue(resetValueForControl(newControl, rule.value)),
            });
          }}
          className="rounded-lg border border-border px-2 py-1.5 text-xs flex-1 min-w-0"
        >
          <option value="">Select field...</option>
          {[baseObject, ...joins.map((j) => j.object)].map((objType) => (
            <optgroup key={objType} label={objType}>
              {getSchemaProperties(schema, objType).map((prop) => (
                <option
                  key={`${objType}.${prop.name}`}
                  value={`${objType}.${prop.name}`}
                >
                  {prop.label} ({prop.type})
                </option>
              ))}
            </optgroup>
          ))}
        </select>

        {/* Operator picker (type-aware) */}
        <select
          value={rule.op}
          onChange={(e) => {
            const op = e.target.value;
            onUpdate({ op, value: asRuleValue(resetValueForControl(valueControlFor(fieldType, op), rule.value)) });
          }}
          className="rounded-lg border border-border px-2 py-1.5 text-xs"
        >
          {operators.map((op) => (
            <option key={op.value} value={op.value}>
              {op.label}
            </option>
          ))}
        </select>

        {/* Value input */}
        {!hideValue && (
          <FilterValueInput
            control={valueControlFor(fieldType, rule.op)}
            value={Array.isArray(rule.value) ? rule.value.map(String) : String(rule.value ?? "")}
            onChange={(value) => onUpdate({ value: asRuleValue(value) })}
            objectType={ruleObject ?? ""}
            property={ruleProperty ?? ""}
          />
        )}

        {/* Remove */}
        <button
          onClick={onRemove}
          className="text-danger hover:text-danger flex-shrink-0"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  // ─── Render ──────────────────────────────────────────────────

  return (
    <div className="space-y-6">
      {/* Schema loading / error */}
      {schemaLoading && (
        <div className="flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-700">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading CRM schema...
        </div>
      )}
      {schemaError && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-700">
          <AlertCircle className="h-4 w-4" />
          Could not load live schema; using defaults. {schemaError}
        </div>
      )}

      {/* Step progress bar — hidden in SQL mode, which is a single-screen flow */}
      {!sqlMode && (
      <div className="flex items-center justify-between">
        {STEPS.map((s, i) => (
          <div key={s.label} className="flex items-center gap-2">
            <button
              onClick={() => i <= step && setStep(i)}
              className={`flex h-8 w-8 items-center justify-center rounded-full text-sm font-medium transition-colors ${
                i < step
                  ? "bg-accent text-white cursor-pointer"
                  : i === step
                  ? "border-2 border-accent text-accent"
                  : "bg-background-tertiary text-foreground-muted"
              }`}
            >
              {i < step ? <Check className="h-4 w-4" /> : i + 1}
            </button>
            <span
              className={`text-xs font-medium ${
                i <= step ? "text-foreground" : "text-foreground-muted"
              }`}
            >
              {s.label}
            </span>
            {i < STEPS.length - 1 && (
              <div
                className={`mx-1 h-px w-8 ${
                  i < step ? "bg-accent" : "bg-skeleton"
                }`}
              />
            )}
          </div>
        ))}
      </div>
      )}

      {/* SQL mode toggle (admins only) */}
      {canUseSqlMode ? (
      <div className="flex items-center gap-2">
        <button
          onClick={() => setSqlMode(!sqlMode)}
          className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
            sqlMode
              ? "border-accent bg-accent-light text-accent"
              : "border-border text-foreground-secondary hover:bg-surface-hover"
          }`}
        >
          <Code className="h-3.5 w-3.5" />
          SQL Mode
        </button>
        {sqlMode && (
          <span className="text-xs text-foreground-muted">
            Write the query directly, then name and save the recipe below.
          </span>
        )}
      </div>
      ) : sqlMode ? (
        <p className="text-xs text-foreground-muted">
          This recipe is written in SQL. Only admins can edit or save SQL recipes.
        </p>
      ) : null}

      {/* SQL Mode */}
      {sqlMode ? (
        <>
        <Card>
          <CardHeader>
            <CardTitle>SQL Query Editor</CardTitle>
            <CardDescription>
              Write raw SQL against crm_objects. Queries are automatically scoped
              to your organization.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <textarea
              value={rawSql}
              onChange={(e) => setRawSql(e.target.value)}
              placeholder={`SELECT
  properties->>'dealname' AS "Deal Name",
  properties->>'amount' AS "Amount",
  properties->>'dealstage' AS "Stage"
FROM crm_objects
WHERE object_type = 'deals'
  AND NULLIF(properties->>'amount', '')::numeric > 10000
ORDER BY NULLIF(properties->>'amount', '')::numeric DESC
LIMIT 100`}
              className="w-full h-64 rounded-lg border border-border bg-background-secondary p-4 font-mono text-sm text-foreground focus:border-accent focus:ring-1 focus:ring-ring"
            />
            {/* Schema reference panel */}
            {schema && (
              <div className="mt-4 rounded-lg border border-border bg-background-secondary p-4">
                <h4 className="text-xs font-semibold text-foreground-secondary mb-2">
                  Available Properties
                </h4>
                <div className="grid grid-cols-2 gap-3">
                  {schema.objectTypes.map((objType) => (
                    <div key={objType}>
                      <p className="text-xs font-semibold text-foreground-secondary mb-1">
                        {objType}
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {getSchemaProperties(schema, objType)
                          .slice(0, 8)
                          .map((prop) => (
                            <code
                              key={prop.name}
                              className="text-[10px] bg-surface border border-border rounded px-1.5 py-0.5 text-foreground-secondary"
                            >
                              {prop.name}
                            </code>
                          ))}
                        {getSchemaProperties(schema, objType).length > 8 && (
                          <span className="text-[10px] text-foreground-muted">
                            +{getSchemaProperties(schema, objType).length - 8} more
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <p className="mt-2 text-xs text-foreground-muted">
              Use <code>crm_objects</code> as the table name. Properties are
              stored as JSONB, access via{" "}
              <code>properties-&gt;&gt;&apos;field_name&apos;</code>. The query
              is automatically scoped to your org.
            </p>
          </CardContent>
        </Card>

        {/* SQL mode is a single-screen flow: name, test, and save live here
            instead of behind the step navigation (R-U3). */}
        <Card>
          <CardHeader>
            <CardTitle>Save Recipe</CardTitle>
            <CardDescription>
              Name your recipe and save it. It will appear in your Recipes list
              and can be attached to dashboard widgets.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <label className="text-sm font-medium text-foreground-secondary">
                Recipe Name
              </label>
              <input
                type="text"
                value={recipeName}
                onChange={(e) => setRecipeName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                placeholder="e.g., High-Value Open Deals (SQL)"
              />
            </div>
            <div>
              <label className="text-sm font-medium text-foreground-secondary">
                Description
              </label>
              <textarea
                value={recipeDescription}
                onChange={(e) => setRecipeDescription(e.target.value)}
                className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                placeholder="What this recipe produces..."
                rows={3}
              />
            </div>

            {(validationErrors.length > 0 || validationWarnings.length > 0 || validationRowPreview !== null) && (
              <div className="space-y-2">
                {validationErrors.length > 0 && (
                  <div className="rounded-lg border border-danger/30 bg-danger/5 p-3 space-y-1">
                    <p className="text-xs font-semibold text-danger flex items-center gap-1.5">
                      <AlertCircle className="h-3.5 w-3.5" />
                      Recipe has errors — fix these before saving:
                    </p>
                    {validationErrors.map((err, i) => (
                      <p key={i} className="text-xs text-danger/80 ml-5">{err}</p>
                    ))}
                  </div>
                )}
                {validationWarnings.length > 0 && (
                  <div className="rounded-lg border border-yellow-500/30 bg-yellow-500/5 p-3 space-y-1">
                    <p className="text-xs font-semibold text-yellow-600 flex items-center gap-1.5">
                      <AlertCircle className="h-3.5 w-3.5" />
                      Warnings — recipe will save but may not produce expected results:
                    </p>
                    {validationWarnings.map((w, i) => (
                      <p key={i} className="text-xs text-yellow-600/80 ml-5">{w}</p>
                    ))}
                  </div>
                )}
                {validationRowPreview !== null && validationErrors.length === 0 && (
                  <div className="rounded-lg border border-success/30 bg-success/5 p-3">
                    <p className="text-xs font-semibold text-success flex items-center gap-1.5">
                      <Check className="h-3.5 w-3.5" />
                      Recipe is valid — preview found {validationRowPreview} row(s)
                    </p>
                    {validationSample.rows.length > 0 && (
                      <SampleRowsTable rows={validationSample.rows} total={validationRowPreview} truncated={validationSample.truncated} />
                    )}
                  </div>
                )}
              </div>
            )}

            <Button
              variant="outline"
              onClick={handleValidate}
              disabled={validating || !rawSql.trim()}
              className="gap-1.5 w-full"
            >
              {validating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Wand2 className="h-3.5 w-3.5" />
              )}
              {validating ? "Testing..." : "Test Recipe"}
            </Button>
          </CardContent>
        </Card>
      </>
      ) : (
        <>
          {/* Step 0: Base Object */}
          {step === 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Select Base Object</CardTitle>
                <CardDescription>
                  Choose the primary CRM object for this recipe
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-3 gap-3">
                  {OBJECT_TYPES.map((obj) => {
                    const propCount = getSchemaProperties(schema, obj.type).length;
                    return (
                      <button
                        key={obj.type}
                        onClick={() => {
                          if (baseObject !== obj.type) {
                            setBaseObject(obj.type);
                            // Reset downstream state when base changes
                            setJoins([]);
                            setSelectedFields([]);
                            setFilters({ operator: "AND", rules: [] });
                            setGroupBy([]);
                            setAggregations([]);
                          }
                        }}
                        className={`flex items-center gap-3 rounded-lg border p-4 transition-colors ${
                          baseObject === obj.type
                            ? "border-accent bg-accent-light"
                            : "border-border hover:bg-surface-hover"
                        }`}
                      >
                        <span className="text-2xl">{obj.icon}</span>
                        <div className="text-left">
                          <p className="text-sm font-semibold text-foreground">
                            {obj.label}
                          </p>
                          <p className="text-xs text-foreground-secondary">
                            {propCount} properties
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Step 1: Joins */}
          {step === 1 && (
            <Card>
              <CardHeader>
                <CardTitle>Connect Related Data</CardTitle>
                <CardDescription>
                  Enrich your {OBJECT_TYPES.find((o) => o.type === baseObject)?.label?.toLowerCase() ?? baseObject} with
                  data from related objects. Click a relationship to add it.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                {/* Active joins */}
                {joins.map((join, i) => {
                  const isFieldMapping = join.via?.startsWith("field:");
                  const fieldMappingProp = isFieldMapping ? join.via.slice("field:".length) : "";
                  const idCandidates = getIdFieldCandidates(baseObject);
                  const rel = (RELATIONSHIP_GRAPH[baseObject] ?? []).find((r) => r.target === join.object);
                  const targetLabel = OBJECT_TYPES.find((o) => o.type === join.object)?.label ?? join.object;
                  const targetIcon = OBJECT_TYPES.find((o) => o.type === join.object)?.icon ?? "";
                  return (
                  <div
                    key={i}
                    className="rounded-lg border border-accent bg-accent-light p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="text-lg">{targetIcon}</span>
                        <div>
                          <p className="text-sm font-semibold text-foreground">{targetLabel}</p>
                          {rel && (
                            <p className="text-xs text-foreground-secondary">{rel.description}</p>
                          )}
                        </div>
                      </div>
                      <button
                        onClick={() => removeJoin(i)}
                        className="text-xs text-danger hover:text-danger"
                      >
                        Remove
                      </button>
                    </div>

                    {/* Connection method */}
                    <div className="space-y-2">
                      <p className="text-xs font-medium text-foreground-secondary">Connection method</p>
                      <div className="flex rounded-md border border-border overflow-hidden text-xs">
                        <button
                          onClick={() => updateJoinVia(i, "associations")}
                          className={`flex-1 px-3 py-1.5 transition-colors ${
                            !isFieldMapping
                              ? "bg-accent text-white font-medium"
                              : "bg-surface text-foreground-secondary hover:bg-surface-hover"
                          }`}
                        >
                          HubSpot Associations
                        </button>
                        <button
                          onClick={() => {
                            const firstCandidate = idCandidates[0]?.name ?? "";
                            updateJoinVia(i, firstCandidate ? `field:${firstCandidate}` : "field:");
                          }}
                          className={`flex-1 px-3 py-1.5 transition-colors ${
                            isFieldMapping
                              ? "bg-accent text-white font-medium"
                              : "bg-surface text-foreground-secondary hover:bg-surface-hover"
                          }`}
                        >
                          Custom ID Field
                        </button>
                      </div>
                      {!isFieldMapping && (
                        <p className="text-[10px] text-foreground-muted">
                          Uses HubSpot&apos;s built-in relationship data. Run{" "}
                          <span className="font-medium">Settings &rarr; Sync Associations</span>{" "}
                          if joins return empty results.
                        </p>
                      )}
                    </div>

                    {/* Field mapping property selector */}
                    {isFieldMapping && (
                      <div className="space-y-1">
                        <select
                          value={fieldMappingProp}
                          onChange={(e) => updateJoinVia(i, `field:${e.target.value}`)}
                          className="w-full rounded-md border border-border bg-surface px-2 py-1.5 text-xs focus:border-accent focus:outline-none"
                        >
                          <option value="">Select a property containing the {join.object} HubSpot ID…</option>
                          {idCandidates.length > 0 && (
                            <optgroup label="Suggested ID fields">
                              {idCandidates.map((c) => (
                                <option key={c.name} value={c.name}>{c.name}</option>
                              ))}
                            </optgroup>
                          )}
                          <optgroup label="All properties">
                            {getSchemaProperties(schema, baseObject)
                              .filter((p) => !idCandidates.find((c) => c.name === p.name))
                              .map((p) => (
                                <option key={p.name} value={p.name}>{p.name}</option>
                              ))}
                          </optgroup>
                        </select>
                        <p className="text-[10px] text-foreground-muted">
                          Matches <code className="bg-surface-hover px-1 rounded">{baseObject}.{fieldMappingProp || "…"}</code> to the {join.object} HubSpot ID. Use for custom 1:1 ID fields.
                        </p>
                      </div>
                    )}

                    {/* Match behavior (join type) */}
                    <div className="space-y-2">
                      <p className="text-xs font-medium text-foreground-secondary">Match behavior</p>
                      <div className="grid grid-cols-2 gap-2">
                        {JOIN_TYPES.map((jt) => (
                          <button
                            key={jt.value}
                            onClick={() => updateJoinType(i, jt.value)}
                            className={`rounded-lg border p-2 text-left transition-colors ${
                              join.joinType === jt.value
                                ? "border-accent bg-surface shadow-sm"
                                : "border-transparent hover:bg-surface"
                            }`}
                          >
                            <p className="text-xs font-semibold text-foreground">
                              {jt.label}
                            </p>
                            <p className="text-[10px] text-foreground-muted">
                              {jt.sqlLabel}
                            </p>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  );
                })}

                {/* Available relationships */}
                {(() => {
                  const relationships = RELATIONSHIP_GRAPH[baseObject] ?? [];
                  const commonRels = relationships.filter((r) => r.common && !joins.find((j) => j.object === r.target));
                  const advancedRels = relationships.filter((r) => !r.common && !joins.find((j) => j.object === r.target));
                  // Also show any object types not in the graph (fallback)
                  const graphTargets = new Set(relationships.map((r) => r.target));
                  const ungraphed = OBJECT_TYPES.filter(
                    (o) => o.type !== baseObject && !graphTargets.has(o.type) && !joins.find((j) => j.object === o.type)
                  );
                  return (
                    <>
                      {commonRels.length > 0 && (
                        <div className="space-y-2">
                          <p className="text-xs font-semibold text-foreground-secondary uppercase tracking-wider">Common relationships</p>
                          <div className="grid gap-2">
                            {commonRels.map((rel) => {
                              const obj = OBJECT_TYPES.find((o) => o.type === rel.target);
                              return (
                                <button
                                  key={rel.target}
                                  onClick={() => addJoin(rel.target)}
                                  className="flex items-start gap-3 rounded-lg border border-border p-3 text-left transition-colors hover:border-accent hover:bg-surface"
                                >
                                  <span className="text-lg mt-0.5">{obj?.icon}</span>
                                  <div className="flex-1 min-w-0">
                                    <p className="text-sm font-medium text-foreground">{rel.label}</p>
                                    <p className="text-xs text-foreground-secondary">{rel.description}</p>
                                    <p className="text-[10px] text-foreground-muted mt-1">{rel.useCase}</p>
                                  </div>
                                  <span className="text-xs text-accent font-medium mt-0.5 shrink-0">+ Add</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                      {(advancedRels.length > 0 || ungraphed.length > 0) && (
                        <div className="space-y-2">
                          <p className="text-xs font-semibold text-foreground-secondary uppercase tracking-wider">Other relationships</p>
                          <div className="grid gap-2">
                            {advancedRels.map((rel) => {
                              const obj = OBJECT_TYPES.find((o) => o.type === rel.target);
                              return (
                                <button
                                  key={rel.target}
                                  onClick={() => addJoin(rel.target)}
                                  className="flex items-start gap-3 rounded-lg border border-dashed border-border p-3 text-left transition-colors hover:border-accent hover:bg-surface"
                                >
                                  <span className="text-lg mt-0.5">{obj?.icon}</span>
                                  <div className="flex-1 min-w-0">
                                    <p className="text-sm font-medium text-foreground">{rel.label}</p>
                                    <p className="text-xs text-foreground-secondary">{rel.description}</p>
                                    <p className="text-[10px] text-foreground-muted mt-1">{rel.useCase}</p>
                                  </div>
                                  <span className="text-xs text-foreground-muted font-medium mt-0.5 shrink-0">+ Add</span>
                                </button>
                              );
                            })}
                            {ungraphed.map((obj) => (
                              <button
                                key={obj.type}
                                onClick={() => addJoin(obj.type)}
                                className="flex items-start gap-3 rounded-lg border border-dashed border-border p-3 text-left transition-colors hover:border-accent hover:bg-surface"
                              >
                                <span className="text-lg mt-0.5">{obj.icon}</span>
                                <div className="flex-1 min-w-0">
                                  <p className="text-sm font-medium text-foreground">{obj.label}</p>
                                  <p className="text-xs text-foreground-secondary">Custom join to {obj.label.toLowerCase()}</p>
                                </div>
                                <span className="text-xs text-foreground-muted font-medium mt-0.5 shrink-0">+ Add</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      {commonRels.length === 0 && advancedRels.length === 0 && ungraphed.length === 0 && joins.length > 0 && (
                        <p className="text-xs text-foreground-muted text-center py-2">All available relationships have been added.</p>
                      )}
                    </>
                  );
                })()}
              </CardContent>
            </Card>
          )}

          {/* Step 2: Fields (schema-aware) */}
          {step === 2 && (
            <Card>
              <CardHeader>
                <CardTitle>Select Fields</CardTitle>
                <CardDescription>
                  Choose properties from each object. Check/uncheck to include.
                  Apply SQL functions to transform values.
                  {selectedFields.length > 0 && (
                    <span className="ml-2 text-accent font-medium">
                      {selectedFields.length} field(s) selected
                    </span>
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="space-y-4">
                  {[baseObject, ...joins.map((j) => j.object)].map(
                    (objType) => {
                      const properties = getSchemaProperties(schema, objType);
                      const search = (fieldSearch[objType] ?? "").toLowerCase();
                      const filtered = search
                        ? properties.filter(
                            (p) =>
                              p.label.toLowerCase().includes(search) ||
                              p.name.toLowerCase().includes(search)
                          )
                        : properties;
                      const selectedCount = selectedFields.filter(
                        (f) => f.object === objType
                      ).length;
                      const isCollapsed = collapsedSections[objType] ?? false;

                      return (
                        <div key={objType} className="rounded-lg border border-border p-4">
                          {/* Section header */}
                          <div className="flex items-center justify-between mb-3">
                            <button
                              onClick={() =>
                                setCollapsedSections({
                                  ...collapsedSections,
                                  [objType]: !isCollapsed,
                                })
                              }
                              className="flex items-center gap-2"
                            >
                              {isCollapsed ? (
                                <ChevronRight className="h-4 w-4 text-foreground-muted" />
                              ) : (
                                <ChevronDown className="h-4 w-4 text-foreground-muted" />
                              )}
                              <Badge variant="secondary">{objType}</Badge>
                              <span className="text-xs text-foreground-secondary">
                                {selectedCount}/{properties.length} selected
                              </span>
                            </button>
                            <div className="flex items-center gap-2">
                              <button
                                onClick={() => selectAllFields(objType)}
                                className="text-xs text-accent hover:text-accent"
                              >
                                Select all
                              </button>
                              <span className="text-foreground-muted">|</span>
                              <button
                                onClick={() => deselectAllFields(objType)}
                                className="text-xs text-foreground-secondary hover:text-foreground-secondary"
                              >
                                Deselect all
                              </button>
                            </div>
                          </div>

                          {!isCollapsed && (
                            <>
                              {/* Search within section */}
                              <div className="relative mb-3">
                                <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-foreground-muted" />
                                <input
                                  type="text"
                                  value={fieldSearch[objType] ?? ""}
                                  onChange={(e) =>
                                    setFieldSearch({
                                      ...fieldSearch,
                                      [objType]: e.target.value,
                                    })
                                  }
                                  placeholder={`Search ${objType} properties...`}
                                  className="w-full rounded-lg border border-border py-1.5 pl-8 pr-3 text-xs text-foreground-secondary placeholder-foreground-muted focus:border-accent focus:ring-1 focus:ring-ring"
                                />
                              </div>

                              {/* Property grid */}
                              <div className="grid grid-cols-2 gap-2">
                                {filtered.map((prop) => {
                                  const isSelected = selectedFields.find(
                                    (f) =>
                                      f.object === objType &&
                                      f.property === prop.name
                                  );
                                  return (
                                    <button
                                      key={`${objType}.${prop.name}`}
                                      onClick={() =>
                                        toggleField(objType, prop.name, prop.label)
                                      }
                                      className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left transition-colors ${
                                        isSelected
                                          ? "border-accent bg-accent-light"
                                          : "border-border hover:bg-surface-hover"
                                      }`}
                                    >
                                      <div>
                                        <p className="text-sm text-foreground">
                                          {prop.label}
                                        </p>
                                        <p className="text-[10px] text-foreground-muted">
                                          {prop.name} &middot;{" "}
                                          <span
                                            className={
                                              prop.type === "number"
                                                ? "text-blue-500"
                                                : prop.type === "date"
                                                ? "text-green-500"
                                                : prop.type === "enumeration"
                                                ? "text-purple-500"
                                                : prop.type === "boolean"
                                                ? "text-orange-500"
                                                : "text-foreground-muted"
                                            }
                                          >
                                            {prop.type}
                                          </span>
                                        </p>
                                      </div>
                                      {isSelected && (
                                        <Check className="h-4 w-4 text-accent" />
                                      )}
                                    </button>
                                  );
                                })}
                              </div>

                              {filtered.length === 0 && (
                                <p className="text-xs text-foreground-muted text-center py-4">
                                  No properties match your search.
                                </p>
                              )}
                            </>
                          )}
                        </div>
                      );
                    }
                  )}

                  {/* SQL functions panel */}
                  {selectedFields.length > 0 && (
                    <div className="rounded-lg border border-border p-4">
                      <h4 className="text-sm font-semibold text-foreground mb-3">
                        Apply SQL Functions & Set Aliases
                      </h4>
                      <div className="space-y-2">
                        {selectedFields.map((field, i) => (
                          <div
                            key={`${field.object}.${field.property}`}
                            className="flex items-center gap-2"
                          >
                            <span className="text-xs text-foreground-muted w-24 truncate flex-shrink-0">
                              {field.object}.
                            </span>
                            <span className="text-sm text-foreground-secondary w-32 truncate flex-shrink-0">
                              {field.property}
                            </span>
                            <select
                              value={field.sqlFunction ?? ""}
                              onChange={(e) => {
                                const updated = [...selectedFields];
                                updated[i] = {
                                  ...updated[i],
                                  sqlFunction:
                                    (e.target.value as SqlFunction) || null,
                                };
                                setSelectedFields(updated);
                              }}
                              className="rounded-lg border border-border px-2 py-1.5 text-xs"
                            >
                              <option value="">No function</option>
                              {SQL_FUNCTIONS.map((cat) => (
                                <optgroup key={cat.category} label={cat.category}>
                                  {cat.functions.map((fn) => (
                                    <option key={fn.value} value={fn.value}>
                                      {fn.label} - {fn.description}
                                    </option>
                                  ))}
                                </optgroup>
                              ))}
                            </select>
                            <input
                              type="text"
                              value={field.alias}
                              onChange={(e) => {
                                const updated = [...selectedFields];
                                updated[i] = {
                                  ...updated[i],
                                  alias: e.target.value,
                                };
                                setSelectedFields(updated);
                              }}
                              className="rounded-lg border border-border px-2 py-1.5 text-xs w-32"
                              placeholder="Column alias"
                            />
                            <button
                              onClick={() =>
                                setSelectedFields(
                                  selectedFields.filter((_, j) => j !== i)
                                )
                              }
                              className="text-danger hover:text-danger flex-shrink-0"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Step 3: Filters (schema-aware) */}
          {step === 3 && (
            <Card>
              <CardHeader>
                <CardTitle>Apply Filters</CardTitle>
                <CardDescription>
                  Filter your data using AND/OR groups with nested conditions.
                  Operator options adapt based on the selected field&apos;s type.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="space-y-3">
                  <div className="rounded-lg border border-border p-4 space-y-3">
                    {/* Top-level group operator */}
                    <div className="flex items-center gap-2">
                      <select
                        value={filters.operator}
                        onChange={(e) =>
                          setFilters({
                            ...filters,
                            operator: e.target.value as "AND" | "OR",
                          })
                        }
                        className="rounded border border-border px-2 py-1 text-xs font-medium"
                      >
                        <option value="AND">AND</option>
                        <option value="OR">OR</option>
                      </select>
                      <span className="text-xs text-foreground-secondary">
                        {filters.operator === "AND"
                          ? "Match all conditions"
                          : "Match any condition"}
                      </span>
                    </div>

                    {/* Filter rules */}
                    {filters.rules.map((rule, i) => {
                      // Check if it's a nested FilterGroup
                      if ("operator" in rule && "rules" in rule) {
                        const nestedGroup = rule as FilterGroup;
                        return (
                          <div
                            key={i}
                            className="ml-4 rounded-lg border border-dashed border-border p-3 space-y-2"
                          >
                            <div className="flex items-center justify-between">
                              <div className="flex items-center gap-2">
                                <select
                                  value={nestedGroup.operator}
                                  onChange={(e) =>
                                    updateNestedGroup(i, {
                                      ...nestedGroup,
                                      operator: e.target.value as "AND" | "OR",
                                    })
                                  }
                                  className="rounded border border-border px-2 py-1 text-xs font-medium"
                                >
                                  <option value="AND">AND</option>
                                  <option value="OR">OR</option>
                                </select>
                                <span className="text-[10px] text-foreground-muted">
                                  Nested group
                                </span>
                              </div>
                              <button
                                onClick={() => removeFilterRule(i)}
                                className="text-danger hover:text-danger"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                            {nestedGroup.rules.map((nestedRule, j) => {
                              if ("field" in nestedRule) {
                                return (
                                  <div key={j}>
                                    {renderFilterRule(
                                      nestedRule as FilterRule,
                                      (updates) =>
                                        updateNestedRule(i, j, updates),
                                      () => removeNestedRule(i, j)
                                    )}
                                  </div>
                                );
                              }
                              return null;
                            })}
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => addNestedRule(i)}
                              className="text-xs"
                            >
                              <Plus className="h-3 w-3 mr-1" />
                              Add condition
                            </Button>
                          </div>
                        );
                      }

                      // Regular FilterRule
                      return (
                        <div key={i}>
                          {renderFilterRule(
                            rule as FilterRule,
                            (updates) => updateFilterRule(i, updates),
                            () => removeFilterRule(i)
                          )}
                        </div>
                      );
                    })}

                    {/* Add buttons */}
                    <div className="flex items-center gap-2 pt-1">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={addFilterRule}
                      >
                        <Plus className="h-3 w-3 mr-1" />
                        Add condition
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={addNestedGroup}
                      >
                        <Plus className="h-3 w-3 mr-1" />
                        Add nested group
                      </Button>
                    </div>

                    {filters.rules.length === 0 && (
                      <p className="text-xs text-foreground-muted text-center py-2">
                        No filters applied. All records will be included.
                      </p>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Step 4: Group & Aggregate */}
          {step === 4 && (
            <Card>
              <CardHeader>
                <CardTitle>Group & Aggregate</CardTitle>
                <CardDescription>
                  Group rows and apply aggregate functions. Skip this step for
                  row-level data.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {/* Group by */}
                <div>
                  <h4 className="text-sm font-semibold text-foreground mb-2">
                    Group By
                  </h4>
                  <SearchableMultiSelect
                    options={allSchemaFields.map((f) => ({
                      value: `${f.object}.${f.name}`,
                      label: f.label,
                      group: f.object,
                    }))}
                    selected={groupBy}
                    onChange={setGroupBy}
                  />
                </div>

                {/* Aggregations */}
                <div>
                  <h4 className="text-sm font-semibold text-foreground mb-2">
                    Aggregations
                  </h4>
                  <div className="space-y-2">
                    {aggregations.map((agg, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <select
                          value={agg.function}
                          onChange={(e) => {
                            const updated = [...aggregations];
                            updated[i] = {
                              ...updated[i],
                              function: e.target.value as AggFunction,
                            };
                            setAggregations(updated);
                          }}
                          className="rounded-lg border border-border px-2 py-1.5 text-xs"
                        >
                          {AGG_FUNCTIONS.map((af) => (
                            <option key={af.value} value={af.value}>
                              {af.label}
                            </option>
                          ))}
                        </select>
                        <select
                          value={agg.field}
                          onChange={(e) => {
                            const updated = [...aggregations];
                            updated[i] = {
                              ...updated[i],
                              field: e.target.value,
                            };
                            setAggregations(updated);
                          }}
                          className="rounded-lg border border-border px-2 py-1.5 text-xs flex-1"
                        >
                          <option value="">Select field...</option>
                          {/* For COUNT, show all fields; for numeric aggs, filter to numbers */}
                          {(agg.function === "COUNT" || agg.function === "COUNT_DISTINCT"
                            ? allSchemaFields
                            : allSchemaFields.filter((f) => f.type === "number")
                          ).map((f) => (
                            <option
                              key={`${f.object}.${f.name}`}
                              value={`${f.object}.${f.name}`}
                            >
                              {f.object}.{f.label}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          value={agg.alias}
                          onChange={(e) => {
                            const updated = [...aggregations];
                            updated[i] = {
                              ...updated[i],
                              alias: e.target.value,
                            };
                            setAggregations(updated);
                          }}
                          className="rounded-lg border border-border px-2 py-1.5 text-xs w-32"
                          placeholder="Column name"
                        />
                        <button
                          onClick={() =>
                            setAggregations(
                              aggregations.filter((_, j) => j !== i)
                            )
                          }
                          className="text-danger hover:text-danger text-xs"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                    {confirmAggregateSwitch && (
                      <div role="alertdialog" aria-label="Switch to aggregated output" className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2 text-xs text-amber-800">
                        <p className="font-semibold">
                          Aggregating replaces row-level output, so these selected columns will be dropped:
                        </p>
                        <ul className="list-disc ml-5">
                          {droppedColumns.map((f) => (
                            <li key={`${f.object}.${f.property}`}>{f.alias || f.property}</li>
                          ))}
                        </ul>
                        <p>Add a column to Group By to keep it.</p>
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            onClick={() => {
                              setConfirmAggregateSwitch(false);
                              addAggregation();
                            }}
                          >
                            Add aggregation and drop these columns
                          </Button>
                          <Button variant="outline" size="sm" onClick={() => setConfirmAggregateSwitch(false)}>
                            Keep row-level data
                          </Button>
                        </div>
                      </div>
                    )}
                    {!confirmAggregateSwitch && aggregations.length > 0 && droppedColumns.length > 0 && (
                      <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                        Not in the output because they are neither grouped nor aggregated:{" "}
                        {droppedColumns.map((f) => f.alias || f.property).join(", ")}.
                      </p>
                    )}
                    <Button variant="outline" size="sm" onClick={requestAddAggregation}>
                      + Add Aggregation
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Step 5: Schedule */}
          {step === 5 && (
            <Card>
              <CardHeader>
                <CardTitle>Schedule</CardTitle>
                <CardDescription>
                  Run this recipe on a schedule to keep data fresh for dashboards
                  and reports.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  {SCHEDULE_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      onClick={() => {
                        setCustomCron("");
                        return preset.cron
                          ? setSchedule({
                              cron: preset.cron,
                              enabled: true,
                            })
                          : setSchedule(null);
                      }}
                      className={`rounded-lg border p-3 text-left transition-colors ${
                        schedule?.cron === preset.cron
                          ? "border-accent bg-accent-light"
                          : "border-border hover:bg-surface-hover"
                      }`}
                    >
                      <p className="text-sm font-medium text-foreground">
                        {preset.label}
                      </p>
                      {preset.cron && (
                        <code className="text-[10px] text-foreground-muted">
                          {preset.cron}
                        </code>
                      )}
                    </button>
                  ))}
                  <button
                    onClick={() => {
                      setCustomCron("");
                      setSchedule(null);
                    }}
                    className={`rounded-lg border p-3 text-left transition-colors ${
                      !schedule
                        ? "border-accent bg-accent-light"
                        : "border-border hover:bg-surface-hover"
                    }`}
                  >
                    <p className="text-sm font-medium text-foreground">
                      No schedule
                    </p>
                    <p className="text-[10px] text-foreground-muted">Run on-demand only</p>
                  </button>
                </div>

                <div className="rounded-lg border border-border p-4 space-y-2">
                  <label htmlFor="custom-cron" className="text-sm font-medium text-foreground">
                    Custom cron expression
                  </label>
                  <input
                    id="custom-cron"
                    type="text"
                    value={customCron}
                    onChange={(e) => {
                      const value = e.target.value;
                      setCustomCron(value);
                      setSchedule(
                        value.trim()
                          ? { cron: value.trim(), enabled: schedule?.enabled ?? true }
                          : null
                      );
                    }}
                    placeholder="0 6 * * 1-5"
                    className="w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm"
                  />
                  {(() => {
                    if (!customCron.trim()) {
                      return (
                        <p className="text-xs text-foreground-muted">
                          Five fields: minute, hour, day of month, month, day of week. Times run in UTC.
                        </p>
                      );
                    }
                    const check = validateCron(customCron);
                    if (!check.ok) {
                      return (
                        <p role="alert" className="text-xs text-danger">
                          {check.error}
                        </p>
                      );
                    }
                    const next = previewNextRun(customCron);
                    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
                    return (
                      <div className="space-y-0.5 text-xs text-foreground-secondary">
                        <p>{describeCron(customCron)}</p>
                        {next && (
                          <p>
                            Next run:{" "}
                            {new Intl.DateTimeFormat(undefined, {
                              dateStyle: "medium",
                              timeStyle: "short",
                              timeZone: zone,
                            }).format(next)}{" "}
                            ({zone}, your browser timezone; the schedule itself runs on UTC)
                          </p>
                        )}
                      </div>
                    );
                  })()}
                </div>

                {schedule && (
                  <div className="rounded-lg border border-border p-4">
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={schedule.enabled}
                        onChange={(e) =>
                          setSchedule({ ...schedule, enabled: e.target.checked })
                        }
                        className="accent-accent"
                      />
                      Enable this schedule so the recipe runs automatically
                    </label>
                    <p className="mt-2 text-xs text-foreground-muted">
                      When enabled, this recipe refreshes on the selected cadence and its datasets update in place.
                    </p>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {/* Step 6: Save */}
          {step === 6 && (
            <Card>
              <CardHeader>
                <CardTitle>Save Recipe</CardTitle>
                <CardDescription>
                  Name your recipe and save it. It will appear in your Recipes
                  list and can be attached to dashboard widgets.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <label className="text-sm font-medium text-foreground-secondary">
                    Recipe Name
                  </label>
                  <input
                    type="text"
                    value={recipeName}
                    onChange={(e) => setRecipeName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                    placeholder="e.g., Open Pipeline by Industry"
                  />
                </div>
                <div>
                  <label className="text-sm font-medium text-foreground-secondary">
                    Description
                  </label>
                  <textarea
                    value={recipeDescription}
                    onChange={(e) => setRecipeDescription(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                    placeholder="What this recipe produces..."
                    rows={3}
                  />
                </div>

                {/* Config preview */}
                <div className="rounded-lg border border-border bg-background-secondary p-4">
                  <h4 className="text-xs font-semibold text-foreground-secondary mb-2">
                    Recipe Summary
                  </h4>
                  <div className="space-y-1 text-sm text-foreground-secondary">
                    <p>
                      <strong>Base:</strong> {baseObject}
                    </p>
                    {joins.length > 0 && (
                      <p>
                        <strong>Joins:</strong>{" "}
                        {joins
                          .map((j) => `${j.joinType} ${j.object}`)
                          .join(", ")}
                      </p>
                    )}
                    <p>
                      <strong>Fields:</strong> {selectedFields.length} selected
                      {selectedFields.filter((f) => f.sqlFunction).length > 0 &&
                        ` (${selectedFields.filter((f) => f.sqlFunction).length} with SQL functions)`}
                    </p>
                    {filters.rules.length > 0 && (
                      <p>
                        <strong>Filters:</strong> {filters.rules.length} condition(s)
                        ({filters.operator})
                      </p>
                    )}
                    {groupBy.length > 0 && (
                      <p>
                        <strong>Group By:</strong> {groupBy.join(", ")}
                      </p>
                    )}
                    {aggregations.length > 0 && (
                      <p>
                        <strong>Aggregations:</strong>{" "}
                        {aggregations
                          .map((a) => `${a.function}(${a.field})`)
                          .join(", ")}
                      </p>
                    )}
                    {schedule && (
                      <p>
                        <strong>Schedule:</strong> {schedule.cron}
                      </p>
                    )}
                  </div>
                </div>

                {/* Validation results */}
                {(validationErrors.length > 0 || validationWarnings.length > 0 || validationRowPreview !== null) && (
                  <div className="space-y-2">
                    {validationErrors.length > 0 && (
                      <div className="rounded-lg border border-danger/30 bg-danger/5 p-3 space-y-1">
                        <p className="text-xs font-semibold text-danger flex items-center gap-1.5">
                          <AlertCircle className="h-3.5 w-3.5" />
                          Recipe has errors — fix these before saving:
                        </p>
                        {validationErrors.map((err, i) => (
                          <p key={i} className="text-xs text-danger/80 ml-5">{err}</p>
                        ))}
                      </div>
                    )}
                    {validationWarnings.length > 0 && (
                      <div className="rounded-lg border border-yellow-500/30 bg-yellow-500/5 p-3 space-y-1">
                        <p className="text-xs font-semibold text-yellow-600 flex items-center gap-1.5">
                          <AlertCircle className="h-3.5 w-3.5" />
                          Warnings — recipe will save but may not produce expected results:
                        </p>
                        {validationWarnings.map((w, i) => (
                          <p key={i} className="text-xs text-yellow-600/80 ml-5">{w}</p>
                        ))}
                      </div>
                    )}
                    {validationRowPreview !== null && validationErrors.length === 0 && (
                      <div className="rounded-lg border border-success/30 bg-success/5 p-3">
                        <p className="text-xs font-semibold text-success flex items-center gap-1.5">
                          <Check className="h-3.5 w-3.5" />
                          Recipe is valid — preview found {validationRowPreview} row(s)
                        </p>
                        {validationSample.rows.length > 0 && (
                          <SampleRowsTable rows={validationSample.rows} total={validationRowPreview} truncated={validationSample.truncated} />
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Test recipe button */}
                <Button
                  variant="outline"
                  onClick={handleValidate}
                  disabled={validating || !baseObject}
                  className="gap-1.5 w-full"
                >
                  {validating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Wand2 className="h-3.5 w-3.5" />
                  )}
                  {validating ? "Testing..." : "Test Recipe"}
                </Button>

                {/* JSON preview */}
                <details className="rounded-lg border border-border">
                  <summary className="cursor-pointer px-4 py-2 text-xs font-medium text-foreground-secondary hover:text-foreground-secondary">
                    View RecipeConfig JSON
                  </summary>
                  <pre className="overflow-auto bg-background-secondary p-4 text-[10px] text-foreground-secondary max-h-64">
                    {JSON.stringify(buildConfig(), null, 2)}
                  </pre>
                </details>
              </CardContent>
            </Card>
          )}
        </>
      )}

      {/* Inline gating message (R-U4) — shown when the config is incomplete */}
      {configIncomplete && gatingMessage && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-700">
          <AlertCircle className="h-3.5 w-3.5 flex-shrink-0" />
          {gatingMessage}
        </div>
      )}

      {/* Navigation buttons. SQL mode is a single screen: no step navigation,
          just Cancel + Save gated on name + query (R-U3). */}
      <div className="flex items-center justify-between">
        <Button
          variant="outline"
          onClick={() => (!sqlMode && step > 0 ? setStep(step - 1) : onCancel?.())}
          className="gap-1.5"
        >
          <ArrowLeft className="h-4 w-4" />
          {!sqlMode && step > 0 ? "Back" : "Cancel"}
        </Button>
        {!sqlMode && step < STEPS.length - 1 ? (
          <Button
            onClick={() => setStep(step + 1)}
            disabled={(step === 0 && !baseObject) || configIncomplete || (step === 5 && scheduleInvalid)}
            className="gap-1.5"
          >
            Next
            <ArrowRight className="h-4 w-4" />
          </Button>
        ) : (
          <Button
            onClick={handleSave}
            disabled={
              !recipeName || validating || configIncomplete || scheduleInvalid || (sqlMode && !rawSql.trim())
            }
            className="gap-1.5"
          >
            {validating ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Save className="h-4 w-4" />
            )}
            {validating ? "Validating..." : "Save Recipe"}
          </Button>
        )}
      </div>
    </div>
  );
}

function formatSampleCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function SampleRowsTable({
  rows,
  total,
  truncated,
}: {
  rows: Record<string, unknown>[];
  total: number;
  truncated: boolean;
}) {
  const columns = Object.keys(rows[0] ?? {});
  return (
    <div className="mt-2 space-y-1.5" data-testid="validation-sample">
      <div className="overflow-x-auto rounded-md border border-success/20 bg-background">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              {columns.map((c) => (
                <th key={c} className="px-2 py-1 font-medium whitespace-nowrap">{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} className="border-b last:border-0">
                {columns.map((c) => (
                  <td key={c} className="px-2 py-1 max-w-[16rem] truncate">{formatSampleCell(row[c])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">
        {truncated
          ? `Showing the first ${rows.length} of ${total} rows.`
          : `Showing all ${rows.length} rows.`}
      </p>
    </div>
  );
}
