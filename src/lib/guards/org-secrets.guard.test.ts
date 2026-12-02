import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Org secrets guard. GET /api/org spread the whole organizations
 * row into its JSON response, so the encrypted HubSpot access and refresh
 * tokens reached the browser. A route may read the token columns for
 * server-side HubSpot calls, but no NextResponse.json(...) or plain
 * Response.json(...) argument may:
 *   (a) spread an org row (`...org`, `...organization`, `...orgRow`, or
 *       `...<v>` for any tracked full-row variable), or pass a tracked
 *       full-row variable directly or as `{ org }` shorthand. A variable is
 *       tracked when it is assigned from either full-row load form:
 *         - `await db.select().from(organizations)` (destructured or not);
 *         - `await db|tx.query.organizations.findFirst({ ... })` whose
 *           argument has no `columns:` restriction;
 *   (b) name accessTokenEncrypted or refreshTokenEncrypted;
 *   (c) name the whole orgConfig object: orgConfig
 *       carries slackWebhookUrl, written by PUT /api/settings/notifications.
 *       A member read (`orgConfig.dataQuality`, `org.orgConfig?.x`,
 *       `orgConfig["x"]`) is a sub-key and is allowed; any other mention
 *       (`orgConfig: org.orgConfig`, `...orgConfig`) is flagged. Returning the
 *       webhook itself as a sub-key is not yet covered.
 * tokenExpiresAt is deliberately not in (b): /api/setup/prerequisites returns
 * it as connection status, and it is not key material. GET /api/org drops it
 * anyway (see its route test). `new NextResponse(JSON.stringify(...))` is out
 * of scope. Return an explicit allowlist of org fields instead. There is no
 * exemption comment: a response never needs the encrypted tokens.
 */

const ROOT = process.cwd();
const API = path.join(ROOT, "src/app/api");

const JSON_CALL_RE = /\b(?:NextResponse|Response)\.json\s*\(/g;
const ORG_SPREAD_NAMES = ["org", "organization", "orgRow"];
const SECRET_IDENT_RE = /\b(accessTokenEncrypted|refreshTokenEncrypted)\b/;
const WHOLE_ORG_CONFIG_RE = /\borgConfig\b(?!\s*(?:\?\.|\.|\[))/;
const FULL_ORG_SELECT_RE =
  /(?:const|let)\s+(?:\[\s*(\w+)\s*\]|(\w+))\s*=\s*await\s+db\s*\.select\(\s*\)\s*\.from\(\s*(?:schema\.)?organizations\b/g;
const ORG_FIND_FIRST_RE =
  /(?:const|let)\s+(\w+)\s*=\s*await\s+(?:db|tx)\s*\.query\s*\.organizations\s*\.findFirst\s*\(/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name === "route.ts") out.push(full);
  }
  return out;
}

/** Text between the paren that opens at `open - 1` and its matching close. */
function balancedArgument(src: string, open: number): string {
  let depth = 1;
  let i = open;
  while (i < src.length && depth > 0) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")") depth--;
    i++;
  }
  return src.slice(open, i - 1);
}

function jsonArguments(src: string): string[] {
  return [...src.matchAll(JSON_CALL_RE)].map((m) => balancedArgument(src, m.index! + m[0].length));
}

function fullOrgRowVars(src: string): string[] {
  const selected = [...src.matchAll(FULL_ORG_SELECT_RE)].map((m) => m[1] ?? m[2]);
  const found = [...src.matchAll(ORG_FIND_FIRST_RE)]
    .filter((m) => !/\bcolumns\s*:/.test(balancedArgument(src, m.index! + m[0].length)))
    .map((m) => m[1]);
  return [...new Set([...selected, ...found])];
}

/** Descriptions of every org-secret leak in a route source. */
export function orgSecretLeaks(src: string): string[] {
  const fullRowVars = fullOrgRowVars(src);
  const spreadNames = [...new Set([...ORG_SPREAD_NAMES, ...fullRowVars])];
  const leaks: string[] = [];
  for (const arg of jsonArguments(src)) {
    for (const name of spreadNames) {
      if (new RegExp(`\\.\\.\\.\\s*${name}\\b`).test(arg)) leaks.push(`spreads ...${name}`);
    }
    const secret = arg.match(SECRET_IDENT_RE);
    if (secret) leaks.push(`names ${secret[1]}`);
    if (WHOLE_ORG_CONFIG_RE.test(arg)) leaks.push("names orgConfig");
    for (const v of fullRowVars) {
      const direct = new RegExp(`^\\s*${v}\\s*(,|$)`).test(arg);
      const shorthand = new RegExp(`[{,]\\s*${v}\\s*[,}]`).test(arg);
      if (direct || shorthand) leaks.push(`returns full org row ${v}`);
    }
  }
  return leaks;
}

describe("org secrets guard", () => {
  const files = walk(API);

  it("scans every API route, including the org route", () => {
    const scanned = files.map((f) => path.relative(ROOT, f));
    expect(scanned).toContain("src/app/api/org/route.ts");
    expect(scanned).toContain("src/app/api/pipelines/route.ts");
  });

  it("no route returns an org row or a HubSpot token column", () => {
    const offenders = files.flatMap((file) =>
      orgSecretLeaks(fs.readFileSync(file, "utf8")).map((leak) => `${path.relative(ROOT, file)}: ${leak}`)
    );
    expect(offenders).toEqual([]);
  });

  it("detects a spread org row in a multi-line response (break-proof)", () => {
    const src = `const [org] = await db.select().from(organizations).where(x).limit(1);\nreturn NextResponse.json({\n  ...org,\n  role: ctx.role,\n});\n`;
    expect(orgSecretLeaks(src)).toEqual(["spreads ...org"]);
  });

  it("detects a full org row returned directly or as shorthand", () => {
    const direct = `const [org] = await db.select().from(schema.organizations).limit(1);\nreturn NextResponse.json(org);\n`;
    const shorthand = `const [org] = await db.select().from(organizations).limit(1);\nreturn NextResponse.json({ org, ok: true }, { status: 200 });\n`;
    expect(orgSecretLeaks(direct)).toEqual(["returns full org row org"]);
    expect(orgSecretLeaks(shorthand)).toEqual(["returns full org row org"]);
  });

  it("detects a token column named inside a response", () => {
    const src = `return NextResponse.json({ token: org.accessTokenEncrypted });\n`;
    expect(orgSecretLeaks(src)).toEqual(["names accessTokenEncrypted"]);
  });

  it("detects a findFirst full-row load returned as shorthand or directly (break-proof)", () => {
    const load = `const org = await db.query.organizations.findFirst({\n  where: eq(schema.organizations.id, ctx.orgId),\n});\n`;
    expect(orgSecretLeaks(`${load}return NextResponse.json({ org });\n`)).toEqual(["returns full org row org"]);
    expect(orgSecretLeaks(`${load}return NextResponse.json(org);\n`)).toEqual(["returns full org row org"]);
  });

  it("detects a spread of any variable bound to a full-row findFirst (break-proof)", () => {
    const src = `const orgData = await db.query.organizations.findFirst({ where });\nreturn NextResponse.json({ ...orgData, ok: true });\n`;
    expect(orgSecretLeaks(src)).toContain("spreads ...orgData");
  });

  it("detects a full org row returned through plain Response.json (break-proof)", () => {
    const src = `const [org] = await db.select().from(organizations).limit(1);\nreturn Response.json(org);\n`;
    expect(orgSecretLeaks(src)).toEqual(["returns full org row org"]);
  });

  it("allows a findFirst restricted with columns to be returned directly", () => {
    const src = `const org = await db.query.organizations.findFirst({\n  where: eq(schema.organizations.id, orgId),\n  columns: { orgConfig: true },\n});\nreturn NextResponse.json(org);\n`;
    expect(orgSecretLeaks(src)).toEqual([]);
  });

  it("allows a full-row findFirst used only server side", () => {
    const src = `const org = await db.query.organizations.findFirst({ where: eq(organizations.id, ctx.orgId) });\nconst t = decrypt(org.accessTokenEncrypted);\nreturn NextResponse.json({ hubId: org.hubId, name: org.name });\n`;
    expect(orgSecretLeaks(src)).toEqual([]);
  });

  it("allows server-side token use and allowlisted org fields", () => {
    const src = `const [org] = await db.select().from(organizations).limit(1);\nconst t = decrypt(org.accessTokenEncrypted);\nreturn NextResponse.json({ hubId: org.hubId, name: org.name });\n`;
    expect(orgSecretLeaks(src)).toEqual([]);
  });

  it("detects the whole orgConfig object named inside a response (break-proof)", () => {
    const src = `const [org] = await db.select({ orgConfig: organizations.orgConfig }).from(organizations).limit(1);\nreturn Response.json({ orgConfig: org.orgConfig });\n`;
    expect(orgSecretLeaks(src)).toEqual(["names orgConfig"]);
  });

  it("allows a route that reads orgConfig server side and returns only a sub-key", () => {
    const src = `const org = await db.query.organizations.findFirst({ where, columns: { orgConfig: true } });\nconst orgConfig = org.orgConfig as Record<string, unknown>;\nreturn NextResponse.json({ settings: orgConfig.dataQuality ?? null, digest: org.orgConfig?.digest });\n`;
    expect(orgSecretLeaks(src)).toEqual([]);
  });
});
