/**
 * Safe formula DSL — public entrypoint.
 *
 * A tokenizer + Pratt parser + interpreter producing an AST evaluated
 * against an explicit context and an allowlisted function registry
 * (arithmetic, comparison, if/coalesce, round/abs/min/max, string/date
 * helpers), with hard caps on input length (tokenizer.MAX_SOURCE_LENGTH) and
 * AST node count (parser.MAX_AST_NODES). Never uses eval/new
 * Function/dynamic code compilation — see src/lib/guards/no-eval.guard.test.ts.
 *
 * This is a strict superset of the `SAFE_TRANSFORMS` table in
 * src/lib/forecast/resolver.ts: `TRANSFORM_ALIASES` below re-expresses every
 * named transform as a formula string in this grammar, and formula.test.ts
 * proves each alias evaluates identically to the original hand-written
 * function for representative inputs. resolver.ts still tries the named
 * lookup and regex fast paths first (unchanged, zero behavior risk); this
 * module is consulted only for expressions those two paths don't recognize.
 */

import { tokenize, FormulaSyntaxError } from "./tokenizer";
import { parse, type AstNode } from "./parser";
import { evaluate, FormulaEvaluationError, type FormulaContext, type FormulaValue } from "./interpreter";

export { FormulaSyntaxError, FormulaEvaluationError };
export type { AstNode, FormulaContext, FormulaValue };
export { tokenize, parse, evaluate };

/**
 * Formula-string equivalents of every SAFE_TRANSFORMS entry in
 * src/lib/forecast/resolver.ts, expressed in this module's grammar. Kept as
 * a mapping (not re-implemented ad hoc) so superset-equivalence is provable:
 * formula.test.ts evaluates each alias through this module and asserts the
 * result matches SAFE_TRANSFORMS[name](value) for a range of inputs.
 */
export const TRANSFORM_ALIASES: Record<string, string> = {
  divide_by_12: "value / 12",
  divide_by_4: "value / 4",
  divide_by_100: "value / 100",
  multiply_by_12: "value * 12",
  multiply_by_100: "value * 100",
  to_number: "number(value)",
  to_string: "string(value)",
  abs: "abs(value)",
  negate: "-number(value)",
  cents_to_dollars: "value / 100",
  dollars_to_cents: "value * 100",
};

/**
 * Parses and evaluates `source` against `context`. Never throws — returns
 * `{ ok: false, error }` on any syntax/evaluation/cap failure so callers
 * (e.g. resolver.ts's warn-and-return-raw fallback) can degrade safely
 * without a try/catch at every call site.
 */
export function evaluateFormula(
  source: string,
  context: FormulaContext
): { ok: true; value: FormulaValue } | { ok: false; error: string } {
  try {
    const ast = parse(source);
    const value = evaluate(ast, context);
    return { ok: true, value };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
}
