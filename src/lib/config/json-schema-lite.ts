/**
 * Hand-rolled Zod → JSON-Schema-lite introspection
 *
 * The recommended mechanism for schema-driven settings panels
 * is "render from the Zod-derived JSON Schema." A dedicated `zod-to-json-schema`
 * dependency is not installed so it is hand-rolled here rather than
 * adding a heavy dep for the ~6 field types the registry's section schemas
 * actually use: string, number, boolean, enum, array-of-string, and
 * record-of-primitive. This module walks a Zod v4 object schema's `.shape`
 * (each field already wrapped in `.default(...)` per registry convention) and
 * produces a small UI-oriented descriptor per field — not a spec-complete
 * JSON Schema document, just enough shape + constraints + default for
 * <ConfigSectionPanel> to render an editable, validating form generically.
 *
 * This is introspection only — it never evaluates or compiles anything user
 * supplied; it reads Zod's own internal `_def` metadata (a plain object graph
 * Zod v4 builds from the schema declaration).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyZodType = any;

export type FieldKind = "string" | "number" | "boolean" | "enum" | "array" | "record";

export interface FieldSchemaLite {
  key: string;
  kind: FieldKind;
  default: unknown;
  /** enum: allowed values. */
  options?: string[];
  /** number: inclusive bounds, when the schema declares them. */
  min?: number;
  max?: number;
  /** number: whether the schema requires an integer. */
  isInt?: boolean;
  /** array/record: the element/value kind — always "string" for the ~6 supported field types. */
  itemKind?: FieldKind;
}

export interface ObjectSchemaLite {
  fields: FieldSchemaLite[];
}

function unwrapDefault(field: AnyZodType): { inner: AnyZodType; defaultValue: unknown } {
  if (field?._def?.type === "default") {
    return { inner: field._def.innerType, defaultValue: field._def.defaultValue };
  }
  return { inner: field, defaultValue: undefined };
}

// Zod v4 attaches `.min()`/`.max()`/`.int()` as entries in `_def.checks`,
// each a `$ZodCheck*` wrapping its own `_zod.def` (e.g.
// `{ check: "greater_than", value: 12, inclusive: true }`,
// `{ check: "less_than", value: 120, inclusive: true }`,
// `{ check: "number_format", format: "safeint" }`) rather than flat
// `minValue`/`maxValue`/`isInt` fields on the number def itself.
function readNumberChecks(def: AnyZodType): { min?: number; max?: number; isInt: boolean } {
  const checks: AnyZodType[] = Array.isArray(def.checks) ? def.checks : [];
  let min: number | undefined;
  let max: number | undefined;
  let isInt = false;
  for (const check of checks) {
    const inner = check?._zod?.def;
    if (!inner) continue;
    if (inner.check === "greater_than" && typeof inner.value === "number") min = inner.value;
    if (inner.check === "less_than" && typeof inner.value === "number") max = inner.value;
    if (inner.check === "number_format" && inner.format === "safeint") isInt = true;
  }
  return { min, max, isInt };
}

function describeField(key: string, field: AnyZodType): FieldSchemaLite | null {
  const { inner, defaultValue } = unwrapDefault(field);
  const def = inner?._def;
  if (!def) return null;

  switch (def.type) {
    case "string":
      return { key, kind: "string", default: defaultValue ?? "" };
    case "number": {
      const { min, max, isInt } = readNumberChecks(def);
      return { key, kind: "number", default: defaultValue ?? 0, min, max, isInt };
    }
    case "boolean":
      return { key, kind: "boolean", default: defaultValue ?? false };
    case "enum":
      return {
        key,
        kind: "enum",
        default: defaultValue,
        options: Array.isArray(def.options) ? def.options : Object.keys(def.entries ?? {}),
      };
    case "array":
      return { key, kind: "array", default: defaultValue ?? [], itemKind: "string" };
    case "record":
      return { key, kind: "record", default: defaultValue ?? {}, itemKind: "string" };
    default:
      // Unsupported field type (nested object, union, etc.) — the panel
      // skips fields it can't describe rather than rendering something
      // wrong; a bespoke tab is still the right tool for those sections.
      return null;
  }
}

/**
 * Describe a Zod object schema's top-level fields (each expected to be
 * wrapped in `.default(...)`, matching every CONFIG_REGISTRY section schema)
 * as an ordered list of field descriptors. Fields whose type isn't one of
 * the ~6 supported kinds are silently omitted, never throw.
 */
export function describeObjectSchema(schema: AnyZodType): ObjectSchemaLite {
  const { inner } = unwrapDefault(schema);
  const shape = inner?.shape ?? inner?._def?.shape;
  if (!shape || typeof shape !== "object") return { fields: [] };

  const fields: FieldSchemaLite[] = [];
  for (const key of Object.keys(shape)) {
    const described = describeField(key, shape[key]);
    if (described) fields.push(described);
  }
  return { fields };
}

/**
 * Describe a whole CONFIG_REGISTRY section schema as the list of fields
 * <ConfigSectionPanel> should render. Most sections are `z.object({...})`,
 * handled by `describeObjectSchema` above. A few sections (e.g. `features`,
 * `fieldVisibility`'s inner map) are a BARE `z.record(...)` or `z.array(...)`
 * at the top level rather than an object with named fields — for those, the
 * whole section is described as a single field keyed by `sectionKey`, so the
 * panel renders one record/array editor for the section's entire value
 * rather than zero fields.
 */
export function describeSectionSchema(sectionKey: string, schema: AnyZodType): ObjectSchemaLite {
  const { inner } = unwrapDefault(schema);
  const def = inner?._def;
  if (def?.type === "object") return describeObjectSchema(schema);
  if (def?.type === "record" || def?.type === "array") {
    const described = describeField(sectionKey, schema);
    return { fields: described ? [described] : [] };
  }
  return describeObjectSchema(schema);
}
