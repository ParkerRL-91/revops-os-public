import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * No-eval guard.
 *
 * The safe formula DSL (src/lib/formula/) exists specifically so user-authored
 * expressions never reach `eval`, `new Function`, or any other dynamic code
 * compilation path — the documented anti-pattern is the `expr-eval` CVE
 * (arbitrary code execution via a crafted expression string). This test
 * source-scans every file under src/lib/formula/ (and the forecast resolver
 * that consumes it) and fails if any forbidden construct appears, so a future
 * "quick fix" can't quietly reintroduce eval-based evaluation.
 */

const FORBIDDEN_PATTERNS: { name: string; re: RegExp }[] = [
  { name: "eval(", re: /\beval\s*\(/ },
  { name: "new Function(", re: /new\s+Function\s*\(/ },
  { name: "Function constructor call", re: /\bFunction\s*\(\s*["'`]/ },
  { name: "vm.Script / vm.runInNewContext", re: /\bvm\.(Script|runIn\w+)\s*\(/ },
];

const SCAN_ROOTS = ["src/lib/formula", "src/lib/forecast/resolver.ts"];

function walk(target: string, out: string[] = []): string[] {
  const stat = fs.statSync(target);
  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      walk(path.join(target, entry.name), out);
    }
  } else if (/\.(ts|tsx)$/.test(target)) {
    out.push(target);
  }
  return out;
}

interface Violation {
  file: string;
  pattern: string;
  line: number;
}

function scan(): Violation[] {
  const cwd = process.cwd();
  const files = SCAN_ROOTS.flatMap((root) => walk(path.join(cwd, root)));
  const violations: Violation[] = [];

  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    const rel = path.relative(cwd, file).split(path.sep).join("/");
    const lines = src.split("\n");

    for (const { name, re } of FORBIDDEN_PATTERNS) {
      lines.forEach((line, i) => {
        if (re.test(line)) {
          violations.push({ file: rel, pattern: name, line: i + 1 });
        }
      });
    }
  }

  return violations;
}

describe("No-eval guard", () => {
  const violations = scan();

  it("the formula DSL and its resolver caller never use eval/new Function/dynamic code compilation", () => {
    const report = violations.map((v) => `${v.file}:${v.line} — ${v.pattern}`).join("\n");
    expect(
      violations,
      `Found forbidden dynamic-code-execution construct(s) in the safe formula DSL. ` +
        `User-authored formulas must only ever pass through the allowlisted ` +
        `tokenizer/parser/interpreter in src/lib/formula/ — never eval, new Function, ` +
        `or vm.Script (the expr-eval CVE anti-pattern).\n${report}`
    ).toEqual([]);
  });

  it("scanned at least the formula module and the resolver (guard isn't silently scanning zero files)", () => {
    const cwd = process.cwd();
    const files = SCAN_ROOTS.flatMap((root) => walk(path.join(cwd, root)));
    expect(files.length).toBeGreaterThan(0);
  });
});
