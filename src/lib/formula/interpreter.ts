/**
 * Interpreter for the safe formula DSL.
 *
 * Walks the AST produced by parser.ts against an explicit context object and
 * an allowlisted function registry. No `eval`/`new Function`/dynamic code
 * compilation anywhere — every operator and function is a plain TypeScript
 * function selected by a switch/lookup, matching the constraint that ships
 * `src/lib/rules/` (JSONLogic-shaped, fixed operator set, no user-defined
 * functions) and the existing `SAFE_TRANSFORMS` table in
 * `src/lib/forecast/resolver.ts`, which this module is a strict superset of.
 *
 * Unknown identifiers/functions throw FormulaEvaluationError; callers decide
 * how to degrade (resolver.ts falls back to the raw value, per the
 * warn-and-return-raw contract already in place today).
 */

import { FormulaSyntaxError, type AstNode } from "./parser";

export class FormulaEvaluationError extends Error {}

export type FormulaContext = Record<string, unknown>;
export type FormulaValue = number | string | boolean | null;

function toNum(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  const n = Number(v);
  return Number.isNaN(n) ? 0 : n;
}

function toStr(v: unknown): string {
  if (v === null || v === undefined) return "";
  return String(v);
}

function toBool(v: unknown): boolean {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string") return v.length > 0 && v.toLowerCase() !== "false" && v !== "0";
  return Boolean(v);
}

function isFalsyEmpty(v: unknown): boolean {
  return v === null || v === undefined || v === "";
}

/**
 * Allowlisted functions. Each entry receives already-evaluated argument
 * values (never raw AST nodes) — arguments cannot introduce side effects,
 * and the function bodies here are the entire surface of what a formula can
 * invoke. Named to align with SAFE_TRANSFORMS and common spreadsheet/CEL
 * naming (round/abs/min/max, if/coalesce, string+date helpers).
 */
const FUNCTIONS: Record<string, (args: unknown[]) => FormulaValue> = {
  if: (args) => (toBool(args[0]) ? (args[1] as FormulaValue) : (args[2] as FormulaValue)),
  coalesce: (args) => {
    for (const a of args) {
      if (!isFalsyEmpty(a)) return a as FormulaValue;
    }
    return null;
  },
  round: (args) => {
    const digits = args.length > 1 ? toNum(args[1]) : 0;
    const factor = Math.pow(10, digits);
    return Math.round(toNum(args[0]) * factor) / factor;
  },
  abs: (args) => Math.abs(toNum(args[0])),
  min: (args) => Math.min(...args.map(toNum)),
  max: (args) => Math.max(...args.map(toNum)),
  floor: (args) => Math.floor(toNum(args[0])),
  ceil: (args) => Math.ceil(toNum(args[0])),
  number: (args) => toNum(args[0]),
  string: (args) => toStr(args[0]),
  concat: (args) => args.map(toStr).join(""),
  upper: (args) => toStr(args[0]).toUpperCase(),
  lower: (args) => toStr(args[0]).toLowerCase(),
  trim: (args) => toStr(args[0]).trim(),
  len: (args) => toStr(args[0]).length,
  is_empty: (args) => isFalsyEmpty(args[0]),
  year: (args) => {
    const d = new Date(toStr(args[0]));
    return Number.isNaN(d.getTime()) ? 0 : d.getUTCFullYear();
  },
  month: (args) => {
    const d = new Date(toStr(args[0]));
    return Number.isNaN(d.getTime()) ? 0 : d.getUTCMonth() + 1;
  },
  day: (args) => {
    const d = new Date(toStr(args[0]));
    return Number.isNaN(d.getTime()) ? 0 : d.getUTCDate();
  },
  days_between: (args) => {
    const a = new Date(toStr(args[0]));
    const b = new Date(toStr(args[1]));
    if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
    return Math.round((b.getTime() - a.getTime()) / 86400000);
  },
};

export function isAllowedFunction(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(FUNCTIONS, name);
}

function evalBinary(op: string, left: unknown, right: unknown): FormulaValue {
  switch (op) {
    case "+":
      // "+" concatenates when either side is a non-numeric string, mirroring
      // common spreadsheet/JS behavior; numeric-looking strings still add.
      if (typeof left === "string" || typeof right === "string") {
        const ln = Number(left);
        const rn = Number(right);
        if (!Number.isNaN(ln) && !Number.isNaN(rn) && left !== "" && right !== "") {
          return ln + rn;
        }
        return toStr(left) + toStr(right);
      }
      return toNum(left) + toNum(right);
    case "-":
      return toNum(left) - toNum(right);
    case "*":
      return toNum(left) * toNum(right);
    case "/": {
      const denom = toNum(right);
      return denom === 0 ? 0 : toNum(left) / denom;
    }
    case "%": {
      const denom = toNum(right);
      return denom === 0 ? 0 : toNum(left) % denom;
    }
    case "==":
      return toNum(left) === toNum(right) || toStr(left) === toStr(right);
    case "!=":
      return !(toNum(left) === toNum(right) || toStr(left) === toStr(right));
    case "<":
      return toNum(left) < toNum(right);
    case "<=":
      return toNum(left) <= toNum(right);
    case ">":
      return toNum(left) > toNum(right);
    case ">=":
      return toNum(left) >= toNum(right);
    case "&&":
      return toBool(left) && toBool(right);
    case "||":
      return toBool(left) || toBool(right);
    default:
      throw new FormulaEvaluationError(`Unsupported operator "${op}"`);
  }
}

function evalNode(node: AstNode, ctx: FormulaContext): FormulaValue {
  switch (node.kind) {
    case "number":
      return node.value;
    case "string":
      return node.value;
    case "identifier": {
      if (node.name === "value") return (ctx["value"] as FormulaValue) ?? null;
      if (!Object.prototype.hasOwnProperty.call(ctx, node.name)) {
        throw new FormulaEvaluationError(`Unknown identifier "${node.name}"`);
      }
      return (ctx[node.name] as FormulaValue) ?? null;
    }
    case "unary": {
      const v = evalNode(node.operand, ctx);
      return node.op === "-" ? -toNum(v) : !toBool(v);
    }
    case "binary": {
      const left = evalNode(node.left, ctx);
      const right = evalNode(node.right, ctx);
      return evalBinary(node.op, left, right);
    }
    case "ternary": {
      const cond = evalNode(node.condition, ctx);
      return toBool(cond) ? evalNode(node.whenTrue, ctx) : evalNode(node.whenFalse, ctx);
    }
    case "call": {
      const fn = FUNCTIONS[node.name];
      if (!fn) {
        throw new FormulaEvaluationError(`Unknown function "${node.name}"`);
      }
      const args = node.args.map((a) => evalNode(a, ctx));
      return fn(args);
    }
  }
}

/** Evaluates a parsed AST against a context. Throws FormulaEvaluationError/FormulaSyntaxError on failure — callers decide how to degrade. */
export function evaluate(ast: AstNode, ctx: FormulaContext): FormulaValue {
  return evalNode(ast, ctx);
}

export { FormulaSyntaxError };
