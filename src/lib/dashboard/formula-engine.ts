/**
 * Formula parser and evaluator for calculated dashboard fields.
 *
 * Supports:
 * - Arithmetic: +, -, *, / with standard precedence (PEMDAS)
 * - Parentheses for grouping
 * - References: [Sum of Amount], [Count] — bracket-wrapped aggregation names
 * - Numeric literals: 100, 0.5, 1000000
 * - Functions: IF, ROUND, ABS, MIN, MAX
 * - Comparison operators: >, <, >=, <=, == (for IF conditions)
 */

// ─── Token types ─────────────────────────────────────────────────

type TokenType =
  | "number"
  | "ref"
  | "op"
  | "cmp"
  | "fn"
  | "lparen"
  | "rparen"
  | "comma";

interface Token {
  type: TokenType;
  value: string | number;
}

// ─── AST types ───────────────────────────────────────────────────

export type ASTNode =
  | { type: "number"; value: number }
  | { type: "ref"; name: string }
  | { type: "binary"; op: string; left: ASTNode; right: ASTNode }
  | { type: "comparison"; op: string; left: ASTNode; right: ASTNode }
  | { type: "call"; fn: string; args: ASTNode[] };

// ─── Tokenizer ───────────────────────────────────────────────────

const FUNCTIONS = new Set(["IF", "ROUND", "ABS", "MIN", "MAX"]);

export function tokenize(formula: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < formula.length) {
    const ch = formula[i];

    // Whitespace
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Numbers
    if (/[0-9.]/.test(ch)) {
      let num = "";
      while (i < formula.length && /[0-9.]/.test(formula[i])) {
        num += formula[i++];
      }
      const parsed = parseFloat(num);
      if (isNaN(parsed)) throw new Error(`Invalid number: ${num}`);
      tokens.push({ type: "number", value: parsed });
      continue;
    }

    // Bracket references: [Sum of Amount]
    if (ch === "[") {
      i++;
      let name = "";
      while (i < formula.length && formula[i] !== "]") {
        name += formula[i++];
      }
      if (i >= formula.length) throw new Error("Unclosed bracket reference");
      i++; // skip ]
      tokens.push({ type: "ref", value: name });
      continue;
    }

    // Comparison operators (must check before single-char ops)
    if (ch === ">" && formula[i + 1] === "=") {
      tokens.push({ type: "cmp", value: ">=" });
      i += 2;
      continue;
    }
    if (ch === "<" && formula[i + 1] === "=") {
      tokens.push({ type: "cmp", value: "<=" });
      i += 2;
      continue;
    }
    if (ch === "=" && formula[i + 1] === "=") {
      tokens.push({ type: "cmp", value: "==" });
      i += 2;
      continue;
    }
    if (ch === ">" || ch === "<") {
      tokens.push({ type: "cmp", value: ch });
      i++;
      continue;
    }

    // Arithmetic operators
    if ("+-*/".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }

    // Parentheses
    if (ch === "(") {
      tokens.push({ type: "lparen", value: "(" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen", value: ")" });
      i++;
      continue;
    }

    // Comma
    if (ch === ",") {
      tokens.push({ type: "comma", value: "," });
      i++;
      continue;
    }

    // Function names
    if (/[A-Za-z_]/.test(ch)) {
      let name = "";
      while (i < formula.length && /[A-Za-z_0-9]/.test(formula[i])) {
        name += formula[i++];
      }
      const upper = name.toUpperCase();
      if (FUNCTIONS.has(upper)) {
        tokens.push({ type: "fn", value: upper });
      } else {
        throw new Error(`Unknown function: ${name}`);
      }
      continue;
    }

    throw new Error(`Unexpected character: ${ch}`);
  }

  return tokens;
}

// ─── Parser (recursive descent) ─────────────────────────────────

class Parser {
  private tokens: Token[];
  private pos = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  parse(): ASTNode {
    if (this.tokens.length === 0) throw new Error("Empty formula");
    const node = this.parseExpression();
    if (this.pos < this.tokens.length) {
      throw new Error(`Unexpected token: ${JSON.stringify(this.tokens[this.pos])}`);
    }
    return node;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private consume(type?: TokenType): Token {
    const tok = this.tokens[this.pos];
    if (!tok) throw new Error("Unexpected end of formula");
    if (type && tok.type !== type) {
      throw new Error(`Expected ${type}, got ${tok.type}`);
    }
    this.pos++;
    return tok;
  }

  // expression = comparison
  private parseExpression(): ASTNode {
    return this.parseComparison();
  }

  // comparison = addition ((">" | "<" | ">=" | "<=" | "==") addition)?
  private parseComparison(): ASTNode {
    let left = this.parseAddition();
    const tok = this.peek();
    if (tok && tok.type === "cmp") {
      this.consume();
      const right = this.parseAddition();
      left = { type: "comparison", op: String(tok.value), left, right };
    }
    return left;
  }

  // addition = multiplication (('+' | '-') multiplication)*
  private parseAddition(): ASTNode {
    let left = this.parseMultiplication();
    while (this.peek()?.type === "op" && (this.peek()!.value === "+" || this.peek()!.value === "-")) {
      const op = String(this.consume().value);
      const right = this.parseMultiplication();
      left = { type: "binary", op, left, right };
    }
    return left;
  }

  // multiplication = unary (('*' | '/') unary)*
  private parseMultiplication(): ASTNode {
    let left = this.parseUnary();
    while (this.peek()?.type === "op" && (this.peek()!.value === "*" || this.peek()!.value === "/")) {
      const op = String(this.consume().value);
      const right = this.parseUnary();
      left = { type: "binary", op, left, right };
    }
    return left;
  }

  // unary = ('-')? primary
  private parseUnary(): ASTNode {
    if (this.peek()?.type === "op" && this.peek()!.value === "-") {
      this.consume();
      const operand = this.parsePrimary();
      return { type: "binary", op: "*", left: { type: "number", value: -1 }, right: operand };
    }
    return this.parsePrimary();
  }

  // primary = number | ref | fn '(' args ')' | '(' expression ')'
  private parsePrimary(): ASTNode {
    const tok = this.peek();
    if (!tok) throw new Error("Unexpected end of formula");

    if (tok.type === "number") {
      this.consume();
      return { type: "number", value: tok.value as number };
    }

    if (tok.type === "ref") {
      this.consume();
      return { type: "ref", name: tok.value as string };
    }

    if (tok.type === "fn") {
      const fnName = String(this.consume().value);
      this.consume("lparen");
      const args: ASTNode[] = [];
      if (this.peek()?.type !== "rparen") {
        args.push(this.parseExpression());
        while (this.peek()?.type === "comma") {
          this.consume();
          args.push(this.parseExpression());
        }
      }
      this.consume("rparen");
      return { type: "call", fn: fnName, args };
    }

    if (tok.type === "lparen") {
      this.consume();
      const expr = this.parseExpression();
      this.consume("rparen");
      return expr;
    }

    throw new Error(`Unexpected token: ${tok.type} (${tok.value})`);
  }
}

// ─── Public API ──────────────────────────────────────────────────

export interface FormulaOptions {
  divisionByZero?: "zero" | "na";
}

export function parseFormula(formula: string): ASTNode {
  const tokens = tokenize(formula.trim());
  return new Parser(tokens).parse();
}

export function evaluateFormula(
  ast: ASTNode,
  context: Record<string, number>,
  options: FormulaOptions = {},
): number | null {
  const divByZero = options.divisionByZero ?? "zero";

  function evaluate(node: ASTNode): number | null {
    switch (node.type) {
      case "number":
        return node.value;

      case "ref":
        return context[node.name] ?? 0;

      case "binary": {
        const left = evaluate(node.left);
        const right = evaluate(node.right);
        if (left === null || right === null) return null;
        switch (node.op) {
          case "+": return left + right;
          case "-": return left - right;
          case "*": return left * right;
          case "/":
            if (right === 0) return divByZero === "zero" ? 0 : null;
            return left / right;
          default: return null;
        }
      }

      case "comparison": {
        const left = evaluate(node.left);
        const right = evaluate(node.right);
        if (left === null || right === null) return 0;
        switch (node.op) {
          case ">": return left > right ? 1 : 0;
          case "<": return left < right ? 1 : 0;
          case ">=": return left >= right ? 1 : 0;
          case "<=": return left <= right ? 1 : 0;
          case "==": return left === right ? 1 : 0;
          default: return 0;
        }
      }

      case "call": {
        switch (node.fn) {
          case "IF": {
            if (node.args.length < 3) throw new Error("IF requires 3 arguments");
            const cond = evaluate(node.args[0]);
            if (cond === null) return null;
            return cond !== 0 ? evaluate(node.args[1]) : evaluate(node.args[2]);
          }
          case "ROUND": {
            if (node.args.length < 2) throw new Error("ROUND requires 2 arguments");
            const val = evaluate(node.args[0]);
            const decimals = evaluate(node.args[1]);
            if (val === null || decimals === null) return null;
            const factor = Math.pow(10, decimals);
            return Math.round(val * factor) / factor;
          }
          case "ABS": {
            if (node.args.length < 1) throw new Error("ABS requires 1 argument");
            const val = evaluate(node.args[0]);
            return val === null ? null : Math.abs(val);
          }
          case "MIN": {
            if (node.args.length < 2) throw new Error("MIN requires 2 arguments");
            const a = evaluate(node.args[0]);
            const b = evaluate(node.args[1]);
            if (a === null || b === null) return null;
            return Math.min(a, b);
          }
          case "MAX": {
            if (node.args.length < 2) throw new Error("MAX requires 2 arguments");
            const a = evaluate(node.args[0]);
            const b = evaluate(node.args[1]);
            if (a === null || b === null) return null;
            return Math.max(a, b);
          }
          default:
            throw new Error(`Unknown function: ${node.fn}`);
        }
      }
    }
  }

  return evaluate(ast);
}

/**
 * Parse and evaluate a formula in one step.
 */
export function computeFormula(
  formula: string,
  context: Record<string, number>,
  options?: FormulaOptions,
): number | null {
  const ast = parseFormula(formula);
  return evaluateFormula(ast, context, options);
}

// ─── Formula presets ─────────────────────────────────────────────

export interface FormulaPreset {
  id: string;
  name: string;
  formula: string;
  description: string;
}

export const FORMULA_PRESETS: FormulaPreset[] = [
  {
    id: "win_rate",
    name: "Win Rate (%)",
    formula: "IF([Count of Won] + [Count of Lost] > 0, [Count of Won] / ([Count of Won] + [Count of Lost]) * 100, 0)",
    description: "Percentage of deals won vs total closed (won + lost)",
  },
  {
    id: "acv",
    name: "Average Contract Value",
    formula: "IF([Count] > 0, [Sum of Amount] / [Count], 0)",
    description: "Average deal amount (total revenue / deal count)",
  },
  {
    id: "pipeline_coverage",
    name: "Pipeline Coverage",
    formula: "IF([Target] > 0, [Pipeline Value] / [Target], 0)",
    description: "Pipeline value divided by revenue target",
  },
  {
    id: "avg_deal_cycle",
    name: "Avg Deal Size per Rep",
    formula: "IF([Unique Owners] > 0, [Sum of Amount] / [Unique Owners], 0)",
    description: "Total revenue divided by number of unique owners",
  },
  {
    id: "close_ratio",
    name: "Close Ratio",
    formula: "IF([Total Deals] > 0, ROUND([Closed Won] / [Total Deals] * 100, 1), 0)",
    description: "Percentage of total deals that are closed-won",
  },
];
