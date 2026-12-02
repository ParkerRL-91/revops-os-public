/**
 * Admin-defined quote variables. Admins define named string variables
 * in Settings → Variables; they are merged into the computed variable set that
 * section bodies interpolate ({{name}}) and test in conditionals ({{#if name}}).
 *
 * A computed variable always wins a name collision (see mergeVariables), and the
 * admin CRUD rejects reserved names at save — so a merge collision is a defensive
 * fallback, not the normal path.
 */
import { RESERVED_VARIABLE_NAMES } from "./rules/tokens";

const NAME_RE = /^[a-z0-9_]+$/;
const MAX_VALUE_LENGTH = 2000;

export type FieldErrors = Record<string, string[]>;

export interface NormalizedVariableInput {
  name: string;
  value: string;
  description: string | null;
  active: boolean;
}

function pushError(errors: FieldErrors, field: string, message: string) {
  (errors[field] ??= []).push(message);
}

/** The reserved computed-variable names an admin variable may not shadow. */
export const RESERVED_NAMES = RESERVED_VARIABLE_NAMES;

/**
 * Validates and normalizes an admin variable. `name` is validated for create
 * only (it is immutable after) — pass validateNameField=false on update.
 */
export function validateVariableInput(
  body: unknown,
  opts: { validateNameField: boolean },
): { value?: NormalizedVariableInput; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const input = (body ?? {}) as Record<string, unknown>;

  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (opts.validateNameField) {
    if (!name) {
      pushError(errors, "name", "Name is required.");
    } else if (!NAME_RE.test(name)) {
      pushError(errors, "name", "Name must be slug-like: lowercase letters, digits, and underscores (e.g. support_tier).");
    } else if (RESERVED_NAMES.includes(name)) {
      pushError(
        errors,
        "name",
        `"${name}" is a reserved computed variable and cannot be redefined. Reserved names: ${RESERVED_NAMES.join(", ")}.`,
      );
    }
  }

  const value = typeof input.value === "string" ? input.value : "";
  if (value.length > MAX_VALUE_LENGTH) {
    pushError(errors, "value", `Keep the value to ${MAX_VALUE_LENGTH} characters or fewer.`);
  }

  const description =
    typeof input.description === "string" && input.description.trim() !== "" ? input.description.trim() : null;
  const active = input.active === undefined ? true : Boolean(input.active);

  if (Object.keys(errors).length) return { errors };
  return { value: { name, value, description, active }, errors };
}

/**
 * Merges admin variables with computed variables. Computed variables win on a
 * name collision — they are the trusted, deal-derived values, and an admin
 * override would silently change a quote's terms.
 */
export function mergeVariables(
  admin: Record<string, string>,
  computed: Record<string, string | number | boolean>,
): Record<string, string | number | boolean> {
  return { ...admin, ...computed };
}

export interface VariableRow {
  id: string;
  name: string;
  value: string;
  description: string | null;
  active: boolean;
  isBuiltin: boolean;
  updatedAt: Date;
}

export function toVariableSummary(row: VariableRow) {
  return {
    id: row.id,
    name: row.name,
    value: row.value,
    description: row.description,
    active: row.active,
    isBuiltin: row.isBuiltin,
    updatedAt: row.updatedAt.toISOString(),
  };
}
