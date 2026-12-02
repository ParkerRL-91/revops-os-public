/**
 * Tokenizer for the safe formula DSL.
 *
 * Splits a formula source string into a flat token stream. Hard length caps
 * are enforced here (not in the parser) so an oversized input never even
 * reaches AST construction.
 */

export type TokenType =
  | "number"
  | "string"
  | "ident"
  | "punct"
  | "eof";

export interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

export const MAX_SOURCE_LENGTH = 2000;

const PUNCTUATION = [
  "==", "!=", "<=", ">=", "&&", "||",
  "+", "-", "*", "/", "%", "(", ")", ",", "?", ":", "<", ">", "!",
];

// Longest-match-first so two-char operators aren't split into two one-char tokens.
const SORTED_PUNCTUATION = [...PUNCTUATION].sort((a, b) => b.length - a.length);

export class FormulaSyntaxError extends Error {}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function isIdentStart(ch: string): boolean {
  return /[a-zA-Z_]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[a-zA-Z0-9_]/.test(ch);
}

export function tokenize(source: string): Token[] {
  if (source.length > MAX_SOURCE_LENGTH) {
    throw new FormulaSyntaxError(`Formula exceeds max length of ${MAX_SOURCE_LENGTH} characters`);
  }

  const tokens: Token[] = [];
  let i = 0;

  while (i < source.length) {
    const ch = source[i];

    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++;
      continue;
    }

    if (isDigit(ch) || (ch === "." && isDigit(source[i + 1] ?? ""))) {
      const start = i;
      while (i < source.length && isDigit(source[i])) i++;
      if (source[i] === ".") {
        i++;
        while (i < source.length && isDigit(source[i])) i++;
      }
      tokens.push({ type: "number", value: source.slice(start, i), pos: start });
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i++;
      let value = "";
      while (i < source.length && source[i] !== quote) {
        if (source[i] === "\\" && i + 1 < source.length) {
          value += source[i + 1];
          i += 2;
        } else {
          value += source[i];
          i++;
        }
      }
      if (source[i] !== quote) {
        throw new FormulaSyntaxError(`Unterminated string literal at position ${start}`);
      }
      i++;
      tokens.push({ type: "string", value, pos: start });
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      while (i < source.length && isIdentPart(source[i])) i++;
      tokens.push({ type: "ident", value: source.slice(start, i), pos: start });
      continue;
    }

    const matchedPunct = SORTED_PUNCTUATION.find((p) => source.startsWith(p, i));
    if (matchedPunct) {
      tokens.push({ type: "punct", value: matchedPunct, pos: i });
      i += matchedPunct.length;
      continue;
    }

    throw new FormulaSyntaxError(`Unexpected character "${ch}" at position ${i}`);
  }

  tokens.push({ type: "eof", value: "", pos: source.length });
  return tokens;
}
