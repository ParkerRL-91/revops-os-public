import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Client-fetch-to-route guard.
 *
 * Every literal client fetch("/api/...") or fetchJson("/api/...") call under src/app and
 * src/components must resolve to an existing route.ts and, when it names a method, to an
 * exported handler for that method. A call to a route that does not exist fails silently in
 * the browser (the Assumptions remove-market button did exactly that), so this fails CI instead.
 * URLs whose query string is built by a template are skipped.
 */

const CALL_RE = /fetch(?:Json)?(?:<[^>]*>)?\(\s*([`"'])(\/api\/[^`"']*)\1(?:\s*,\s*\{([^}]{0,300}))?/g;
const METHOD_EXPORT_RE = /export\s+(?:async\s+function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g;

const WRAPPER_ALLOWLIST: Record<string, string> = {
  "src/components/settings/quoting/api.ts": "Forwards a caller-supplied path under /api/quoting/, so the target is only known at the call sites.",
};

function walk(dir: string, accept: (file: string) => boolean, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, accept, out);
    else if (accept(full)) out.push(full);
  }
  return out;
}

function routeTable(): Array<{ pattern: RegExp; route: string; methods: Set<string> }> {
  const apiRoot = path.join(process.cwd(), "src", "app", "api");
  return walk(apiRoot, (f) => path.basename(f) === "route.ts").map((file) => {
    const route = "/api/" + path.relative(apiRoot, path.dirname(file)).split(path.sep).join("/");
    const methods = new Set([...fs.readFileSync(file, "utf8").matchAll(METHOD_EXPORT_RE)].map((m) => m[1]));
    const parts = route
      .replace(/\/$/, "")
      .split("/")
      .filter(Boolean)
      .map((seg) => {
        if (seg.startsWith("[...")) return ".+";
        if (seg.startsWith("[")) return "[^/]+";
        return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      });
    return { pattern: new RegExp("^/" + parts.join("/") + "/?$"), route, methods };
  });
}

function clientFiles(): string[] {
  const cwd = process.cwd();
  const apiRoot = path.join(cwd, "src", "app", "api") + path.sep;
  const accept = (f: string) => /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f) && !f.startsWith(apiRoot);
  return [...walk(path.join(cwd, "src", "app"), accept), ...walk(path.join(cwd, "src", "components"), accept)];
}

describe("Client fetch calls resolve to an existing route and method", () => {
  it("every literal /api fetch has a matching route file and exported method", () => {
    const table = routeTable();
    const problems: string[] = [];
    for (const file of clientFiles()) {
      if (path.relative(process.cwd(), file) in WRAPPER_ALLOWLIST) continue;
      const src = fs.readFileSync(file, "utf8");
      for (const m of src.matchAll(CALL_RE)) {
        const url = m[2].split("?")[0];
        const opts = m[3] ?? "";
        const methodMatch = opts.match(/method:\s*["'](\w+)["']/);
        const method = (methodMatch?.[1] ?? "GET").toUpperCase();
        if (/[^/]\$\{/.test(url)) continue;
        const normalized = url.replace(/\$\{[^}]*\}/g, "X");
        const hits = table.filter((t) => t.pattern.test(normalized));
        const line = src.slice(0, m.index).split("\n").length;
        const where = `${path.relative(process.cwd(), file)}:${line}`;
        if (hits.length === 0) problems.push(`${where}  no route for ${method} ${url}`);
        else if (methodMatch && hits.every((t) => !t.methods.has(method))) {
          problems.push(`${where}  no ${method} handler for ${url} (route exports ${[...hits[0].methods].join(", ")})`);
        }
      }
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("the route table is not empty and includes the market delete route", () => {
    const table = routeTable();
    expect(table.length).toBeGreaterThan(100);
    const hit = table.find((t) => t.pattern.test("/api/forecast/segments/emea"));
    expect(hit?.methods.has("DELETE")).toBe(true);
  });
});
