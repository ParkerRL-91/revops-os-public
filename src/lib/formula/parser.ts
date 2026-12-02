/**
 * Pratt parser for the safe formula DSL.
 *
 * Produces a plain-object AST (no functions, no closures) so it can be
 * trivially size-checked (`countNodes`) before evaluation. Grammar is
 * intentionally small and non-Turing-complete: no loops, no assignment, no
 * statement sequencing — expressions only, modeled on Google CEL.
 *
 * Grammar (highest to lowest precedence):
 *   primary    := number | string | ident | ident "(" args ")" | "(" expr ")"
 *   unary      := ("-" | "!") unary | primary
 *   multiplicative := unary (("*" | "/" | "%") unary)*
 *   additive   := multiplicative (("+" | "-") multiplicative)*
 *   comparison := additive (("<" | "<=" | ">" | ">=") additive)*
 *   equality   := comparison (("==" | "!=") comparison)*
 *   logicalAnd := equality ("&&" equality)*
 *   logicalOr  := logicalAnd ("||" logicalAnd)*
 *   ternary    := logicalOr ("?" expr ":" expr)?
 */

import { tokenize, FormulaSyntaxError, type Token } from "./tokenizer";

export const MAX_AST_NODES = 200;

export type AstNode =
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "identifier"; name: string }
  | { kind: "call"; name: string; args: AstNode[] }
  | { kind: "unary"; op: "-" | "!"; operand: AstNode }
  | { kind: "binary"; op: string; left: AstNode; right: AstNode }
  | { kind: "ternary"; condition: AstNode; whenTrue: AstNode; whenFalse: AstNode };

class ParserState {
  private tokens: Token[];
  private idx = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  peek(): Token {
    return this.tokens[this.idx];
  }

  next(): Token {
    return this.tokens[this.idx++];
  }

  expectPunct(value: string): void {
    const t = this.next();
    if (t.type !== "punct" || t.value !== value) {
      throw new FormulaSyntaxError(`Expected "${value}" at position ${t.pos}, got "${t.value || "<eof>"}"`);
    }
  }

  atEnd(): boolean {
    return this.peek().type === "eof";
  }
}

function parsePrimary(s: ParserState): AstNode {
  const t = s.peek();

  if (t.type === "number") {
    s.next();
    return { kind: "number", value: Number(t.value) };
  }

  if (t.type === "string") {
    s.next();
    return { kind: "string", value: t.value };
  }

  if (t.type === "punct" && t.value === "(") {
    s.next();
    const inner = parseTernary(s);
    s.expectPunct(")");
    return inner;
  }

  if (t.type === "ident") {
    s.next();
    if (s.peek().type === "punct" && s.peek().value === "(") {
      s.next();
      const args: AstNode[] = [];
      if (!(s.peek().type === "punct" && s.peek().value === ")")) {
        args.push(parseTernary(s));
        while (s.peek().type === "punct" && s.peek().value === ",") {
          s.next();
          args.push(parseTernary(s));
        }
      }
      s.expectPunct(")");
      return { kind: "call", name: t.value, args };
    }
    return { kind: "identifier", name: t.value };
  }

  throw new FormulaSyntaxError(`Unexpected token "${t.value || "<eof>"}" at position ${t.pos}`);
}

function parseUnary(s: ParserState): AstNode {
  const t = s.peek();
  if (t.type === "punct" && (t.value === "-" || t.value === "!")) {
    s.next();
    return { kind: "unary", op: t.value, operand: parseUnary(s) };
  }
  return parsePrimary(s);
}

function parseBinaryLevel(
  s: ParserState,
  ops: string[],
  next: (s: ParserState) => AstNode
): AstNode {
  let left = next(s);
  while (true) {
    const t = s.peek();
    if (t.type !== "punct" || !ops.includes(t.value)) break;
    s.next();
    const right = next(s);
    left = { kind: "binary", op: t.value, left, right };
  }
  return left;
}

const parseMultiplicative = (s: ParserState) => parseBinaryLevel(s, ["*", "/", "%"], parseUnary);
const parseAdditive = (s: ParserState) => parseBinaryLevel(s, ["+", "-"], parseMultiplicative);
const parseComparison = (s: ParserState) => parseBinaryLevel(s, ["<", "<=", ">", ">="], parseAdditive);
const parseEquality = (s: ParserState) => parseBinaryLevel(s, ["==", "!="], parseComparison);
const parseLogicalAnd = (s: ParserState) => parseBinaryLevel(s, ["&&"], parseEquality);
const parseLogicalOr = (s: ParserState) => parseBinaryLevel(s, ["||"], parseLogicalAnd);

function parseTernary(s: ParserState): AstNode {
  const condition = parseLogicalOr(s);
  const t = s.peek();
  if (t.type === "punct" && t.value === "?") {
    s.next();
    const whenTrue = parseTernary(s);
    s.expectPunct(":");
    const whenFalse = parseTernary(s);
    return { kind: "ternary", condition, whenTrue, whenFalse };
  }
  return condition;
}

export function countNodes(node: AstNode): number {
  switch (node.kind) {
    case "number":
    case "string":
    case "identifier":
      return 1;
    case "unary":
      return 1 + countNodes(node.operand);
    case "binary":
      return 1 + countNodes(node.left) + countNodes(node.right);
    case "ternary":
      return 1 + countNodes(node.condition) + countNodes(node.whenTrue) + countNodes(node.whenFalse);
    case "call":
      return 1 + node.args.reduce((sum, a) => sum + countNodes(a), 0);
  }
}

/** Parses a formula source string into an AST. Throws FormulaSyntaxError on malformed input or a node-count cap violation. */
export function parse(source: string): AstNode {
  const tokens = tokenize(source);
  const state = new ParserState(tokens);
  const ast = parseTernary(state);
  if (!state.atEnd()) {
    const t = state.peek();
    throw new FormulaSyntaxError(`Unexpected trailing token "${t.value}" at position ${t.pos}`);
  }
  if (countNodes(ast) > MAX_AST_NODES) {
    throw new FormulaSyntaxError(`Formula exceeds max AST node count of ${MAX_AST_NODES}`);
  }
  return ast;
}

export { FormulaSyntaxError };
