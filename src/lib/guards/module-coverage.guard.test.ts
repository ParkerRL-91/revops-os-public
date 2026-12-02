import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { MODULE_KEYS, MODULE_REGISTRY, type ModuleKey } from "@/lib/modules/registry";

/**
 * Module-coverage guard.
 *
 * Every route.ts under a module's apiPrefixes must call
 * withModule(ctx, "<key>") for that module, so turning a module off in
 * Settings makes its API return 404 and a newly added route cannot quietly
 * skip the gate. A route that is intentionally ungated (a cron endpoint with
 * no tenant, say) carries `// module-exempt: <reason>`.
 */

const EXEMPT_RE = /\/\/\s*module-exempt:\s*\S.+/;

function wiredRe(key: ModuleKey): RegExp {
  return new RegExp(`withModule\\(\\s*[\\w.]+\\s*,\\s*["']${key}["']\\s*\\)`);
}

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name === "route.ts") out.push(full);
  }
  return out;
}

interface RouteSource {
  file: string;
  src: string;
}

function moduleForRoute(file: string): ModuleKey | null {
  for (const key of MODULE_KEYS) {
    for (const prefix of MODULE_REGISTRY[key].apiPrefixes) {
      const dir = `src/app${prefix}/`;
      if (file.startsWith(dir)) return key;
    }
  }
  return null;
}

function isWired(route: RouteSource, key: ModuleKey): boolean {
  return wiredRe(key).test(route.src) || EXEMPT_RE.test(route.src);
}

export function findUnwiredRoutes(routes: RouteSource[]): string[] {
  return routes
    .filter((r) => {
      const key = moduleForRoute(r.file);
      return key !== null && !isWired(r, key);
    })
    .map((r) => r.file);
}

function scanRepo(): RouteSource[] {
  const root = path.join(process.cwd(), "src", "app", "api");
  return walk(root).map((full) => ({
    file: path.relative(process.cwd(), full).split(path.sep).join("/"),
    src: fs.readFileSync(full, "utf8"),
  }));
}

describe("Module-coverage guard", () => {
  const routes = scanRepo();
  const inModules = routes.filter((r) => moduleForRoute(r.file) !== null);

  it("every module route calls withModule or carries module-exempt", () => {
    const violations = findUnwiredRoutes(inModules);
    expect(
      violations,
      `Routes under a module API prefix must call withModule(ctx, "<key>") after withTenant ` +
        `(import from "@/lib/modules/guards"), or carry "// module-exempt: <reason>".\n${violations.join("\n")}`
    ).toEqual([]);
  });

  it("the gtm layout calls requireModule(\"gtm\")", () => {
    const layout = fs.readFileSync(path.join(process.cwd(), "src", "app", "(gtm)", "layout.tsx"), "utf8");
    expect(layout).toMatch(/requireModule\(\s*["']gtm["']\s*\)/);
  });

  it("fixture: a gtm route with no withModule call is reported", () => {
    const bad = { file: "src/app/api/gtm/new/route.ts", src: "export async function GET() {}" };
    expect(findUnwiredRoutes([bad])).toEqual([bad.file]);
  });

  it("fixture: a quoting route gated for the wrong module is reported", () => {
    const bad = {
      file: "src/app/api/quoting/x/route.ts",
      src: 'const denied = await withModule(ctx, "gtm");',
    };
    expect(findUnwiredRoutes([bad])).toEqual([bad.file]);
  });

  it("fixture: a wired route, an exempt route and a non-module route pass", () => {
    const ok = [
      { file: "src/app/api/gtm/a/route.ts", src: 'const d = await withModule(ctx, "gtm");' },
      { file: "src/app/api/gtm/b/route.ts", src: "// module-exempt: cron endpoint without a tenant\nexport async function POST() {}" },
      { file: "src/app/api/pipeline/route.ts", src: "export async function GET() {}" },
    ];
    expect(findUnwiredRoutes(ok)).toEqual([]);
  });
});
