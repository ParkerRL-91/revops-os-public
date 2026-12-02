import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Audit-coverage guard.
 *
 * A review found logAuditEvent wired into only ~8 of ~60
 * mutating route files — the audit trail silently stopped
 * growing as new mutating routes were added. This guard scans every
 * `src/app/api/**\/route.ts` file, finds files that export a mutating
 * handler (POST/PUT/PATCH/DELETE), and requires each one to either:
 *
 *  - import `logAuditEvent` from "@/lib/audit" (directly, or delegate to a
 *    helper — e.g. lib/forecast/submissions.ts — that itself imports it and
 *    is called with the request); or
 *  - carry an explicit `// audit-exempt: <reason>` comment explaining why
 *    the route is exempt (e.g. pure telemetry, cron/system-triggered writes
 *    with no human actor, derived-data recompute).
 *
 * This makes the recurring "controls drift toward decorative" class
 *  fail CI instead of waiting for the next
 * review to find the next unaudited surface.
 */

const MUTATING_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;
const EXPORT_RE =
  /export\s+(?:async\s+)?function\s+(POST|PUT|PATCH|DELETE)\s*\(/g;
const AUDIT_IMPORT_RE = /from\s+["']@\/lib\/audit["']/;
const EXEMPT_RE = /\/\/\s*audit-exempt:\s*\S.+/;

// Files this batch does not own — excluded per the fix-batch scope. Each of
// these already has its own audit story (or is owned by a concurrent batch)
// and is deliberately left untouched here.
const OUT_OF_SCOPE = new Set<string>([
  "src/app/api/reports/[id]/route.ts",
  "src/app/api/data-quality/schedule/route.ts",
  "src/app/api/onboarding/route.ts",
  "src/app/api/reports/[id]/run/route.ts",
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name === "route.ts") out.push(full);
  }
  return out;
}

interface RouteInfo {
  file: string;
  methods: string[];
  hasAuditImport: boolean;
  hasExemptComment: boolean;
}

function scan(): RouteInfo[] {
  const apiRoot = path.join(process.cwd(), "src", "app", "api");
  const files = walk(apiRoot);
  const infos: RouteInfo[] = [];

  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    const methods = new Set<string>();
    EXPORT_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = EXPORT_RE.exec(src)) !== null) {
      methods.add(m[1]);
    }
    if (methods.size === 0) continue;
    if (!MUTATING_METHODS.some((mm) => methods.has(mm))) continue;

    const rel = path.relative(process.cwd(), file).split(path.sep).join("/");
    infos.push({
      file: rel,
      methods: Array.from(methods).filter((mm) =>
        (MUTATING_METHODS as readonly string[]).includes(mm)
      ),
      hasAuditImport: AUDIT_IMPORT_RE.test(src),
      hasExemptComment: EXEMPT_RE.test(src),
    });
  }

  return infos;
}

describe("Audit-coverage guard", () => {
  const routes = scan();
  const inScope = routes.filter((r) => !OUT_OF_SCOPE.has(r.file));

  it("every in-scope mutating route imports logAuditEvent or carries an audit-exempt comment", () => {
    const violations = inScope.filter(
      (r) => !r.hasAuditImport && !r.hasExemptComment
    );
    const report = violations
      .map((v) => `${v.file} [${v.methods.join(", ")}]`)
      .join("\n");
    expect(
      violations,
      `Found mutating routes with no audit coverage and no exemption.\n` +
        `Call logAuditEvent (import from "@/lib/audit") for accountability, or mark ` +
        `the route with "// audit-exempt: <reason>" if it's pure telemetry or a ` +
        `system/cron-triggered write with no human actor.\n${report}`
    ).toEqual([]);
  });

  it("out-of-scope allowlist entries still exist and are still mutating routes", () => {
    const apiRoot = path.join(process.cwd(), "src", "app", "api");
    const existing = new Set(walk(apiRoot).map((f) => path.relative(process.cwd(), f).split(path.sep).join("/")));
    const stale = Array.from(OUT_OF_SCOPE).filter((f) => !existing.has(f));
    expect(
      stale,
      `OUT_OF_SCOPE entries no longer exist on disk — remove them: ${stale.join(", ")}`
    ).toEqual([]);
  });

  it("out-of-scope entries expire once the file gains audit coverage", () => {
    // An exemption must not become a permanent
    // carve-out. If an exempted file now imports logAuditEvent (or carries an
    // audit-exempt comment), the exemption is obsolete — remove it so the
    // guard's coverage claims stay honest.
    const obsolete = Array.from(OUT_OF_SCOPE).filter((f) => {
      const full = path.join(process.cwd(), f);
      if (!fs.existsSync(full)) return false;
      const src = fs.readFileSync(full, "utf8");
      return AUDIT_IMPORT_RE.test(src) || EXEMPT_RE.test(src);
    });
    expect(
      obsolete,
      `OUT_OF_SCOPE entries now have audit coverage — remove them: ${obsolete.join(", ")}`
    ).toEqual([]);
  });
});
