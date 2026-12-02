import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Malformed-body guard.
 *
 * A bare `await request.json()` throws on a malformed or empty body, which surfaces as a 500.
 * Route handlers read the body through readJson (or readJsonObject) from "@/lib/api/read-json",
 * which answers 400. A direct call is accepted only inside a try block, with a trailing .catch,
 * or on a reasoned allowlist entry.
 */

const ALLOWLIST: Record<string, string> = {};

const CALL_RE = /\b(?:request|req)\.json\(\)/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name === "route.ts") out.push(full);
  }
  return out;
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/\/\/[^\n]*/g, (m) => " ".repeat(m.length));
}

function insideTry(src: string, index: number): boolean {
  const stack: boolean[] = [];
  const re = /\btry\s*\{|[{}]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) && m.index < index) {
    if (m[0] === "}") stack.pop();
    else stack.push(m[0] !== "{");
  }
  return stack.some(Boolean);
}

export function findBareJsonCalls(source: string): number[] {
  const src = stripComments(source);
  const lines: number[] = [];
  for (const m of src.matchAll(CALL_RE)) {
    const after = src.slice(m.index + m[0].length, m.index + m[0].length + 20);
    if (/^\s*\.catch\(/.test(after)) continue;
    if (insideTry(src, m.index)) continue;
    lines.push(src.slice(0, m.index).split("\n").length);
  }
  return lines;
}

describe("Malformed-body guard", () => {
  const root = path.join(process.cwd(), "src", "app", "api");
  const routes = walk(root).map((full) => ({
    file: path.relative(process.cwd(), full).split(path.sep).join("/"),
    src: fs.readFileSync(full, "utf8"),
  }));

  it("no route outside the allowlist calls request.json() without a try, a .catch or the helper", () => {
    const violations = routes
      .filter((r) => !(r.file in ALLOWLIST))
      .flatMap((r) => findBareJsonCalls(r.src).map((line) => `${r.file}:${line}`));
    expect(
      violations,
      `Read the body with readJson(request) from "@/lib/api/read-json" and return it when it is a NextResponse.\n${violations.join("\n")}`
    ).toEqual([]);
  });

  it("allowlist entries exist, carry a reason and still violate", () => {
    for (const [file, reason] of Object.entries(ALLOWLIST)) {
      const route = routes.find((r) => r.file === file);
      expect(route, `${file} no longer exists; remove it from ALLOWLIST`).toBeDefined();
      expect(reason.length).toBeGreaterThan(0);
      expect(findBareJsonCalls(route!.src).length, `${file} is fixed now; remove it from ALLOWLIST`).toBeGreaterThan(0);
    }
  });

  it("fixture: a bare call is reported", () => {
    expect(findBareJsonCalls("export async function POST(request: Request) {\n  const body = await request.json();\n}")).toEqual([2]);
  });

  it("fixture: calls inside a try, with a .catch, or in a comment pass", () => {
    const ok = [
      "async function f(request: Request) { let b; try { b = await request.json(); } catch { b = null; } }",
      "async function f(request: Request) { const b = await request.json().catch(() => null); }",
      "// const body = await request.json();\nasync function f() {}",
    ];
    for (const src of ok) expect(findBareJsonCalls(src)).toEqual([]);
  });

  it("fixture: a call after a closed try block is reported", () => {
    expect(findBareJsonCalls("async function f(request: Request) {\n try { x(); } catch {}\n const b = await request.json();\n}")).toEqual([3]);
  });
});
