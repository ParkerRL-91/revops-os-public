import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * HubSpot error-leak guard.
 *
 * HubSpotApiError carries HubSpot's raw response body on `.body` and inside
 * its message ("HubSpot API error 400: {...}"). That text can name portal
 * IDs, property internals and scope lists, so it must never reach the browser.
 * A route that catches an error which can be a HubSpotApiError has to answer
 * with a fixed message (map it with mapHubSpotError first) and keep the real
 * error in the server log or audit trail only.
 *
 * Rule 1 scans `src/app/api/** /route.ts` files that can surface a
 * HubSpotApiError (they import the HubSpot client, the quoting library whose
 * write methods call HubSpot, or the sync engine). Inside every `catch (x)`
 * block it flags a `Response.json(...)` / `NextResponse.json(...)` whose
 * arguments serialize `x.message`, `x.body`, `String(x)`, `${x}`, or a local
 * variable derived from those. A response inside an `if (x instanceof Foo)`
 * branch is exempt when every narrowed class is a domain error, not `Error` or
 * `HubSpotApiError`.
 *
 * Rule 2 scans shared response helpers under `src/lib/**` for a
 * `Response.json(...)` inside an `if (x instanceof HubSpotApiError)` branch
 * that serializes `x.message` or `x.body`, because routes delegate their catch
 * to such helpers.
 *
 * Rule 3 covers the wrapped path, where the leak was a result
 * object rather than a response: in `src/lib/quoting/**` and in the routes Rule 1
 * scans, a caught error's text (`x.message`, `errorMessage(x)`, `String(x)` or a
 * local derived from them) must not be put in a `message`/`error`/`attachError`/
 * `errorMessage` property, an `AttachError`, or a `failExport`/`mark*Failed`
 * call, and no `AttachError` may be built from any error's `.message`. Console
 * and audit calls are exempt: they are server-side only.
 *
 * Responses are found as `(Next)Response.json(...)` and `new Response(...)`.
 * Known gap: an aliased `const json = NextResponse.json` is not
 * followed, and Rule 2 only reads `if (x instanceof HubSpotApiError)` branches.
 *
 * Every hit must be fixed or listed in KNOWN_DEBT with the exact site count
 * and the reason it is not fixed here. A KNOWN_DEBT entry that no longer
 * matches the scan fails the guard, so the list shrinks as sites are fixed.
 */

const ROOT = process.cwd();

const HUBSPOT_SOURCE_RE = /from\s+["']@\/lib\/(?:hubspot|quoting|sync)(?:\/[^"']*)?["']/;

const KNOWN_DEBT: Record<string, { count: number; reason: string }> = {
  "src/app/api/crm/owners/route.ts": {
    count: 1,
    reason: "Rethrows the HubSpot owners fetch error (hsError) and answers with its message. Outside's file scope; fix with mapHubSpotError plus a fixed message.",
  },
  "src/app/api/pipeline/snapshots/backfill/route.ts": {
    count: 1,
    reason: "Answers a failed backfillSnapshotsFromHistory (HubSpot property-history reads) with the error message. Outside's file scope.",
  },
  "src/app/api/sync/fields/route.ts": {
    count: 2,
    reason: "GET and PUT answer failed HubSpot property calls with the error message. Outside's file scope.",
  },
  "src/app/api/sync/route.ts": {
    count: 1,
    reason: "Token-refresh catch interpolates the error message. HubSpotClient.refreshToken throws fixed-message HubSpotAuthErrors, so the residual exposure is network and decrypt error text. Outside's file scope.",
  },
  "src/app/api/data-quality/remediate/route.ts": {
    count: 1,
    reason: "A failed batchUpdateHubSpot puts the error message in the hubspotSync.errors result the route returns. Outside's file scope.",
  },
  "src/app/api/recipes/bulk-update/route.ts": {
    count: 1,
    reason: "Same pattern as data-quality/remediate: the HubSpot sync error message goes into the returned hubspotSync.errors. Outside's file scope.",
  },
  "src/app/api/sync/cron/route.ts": {
    count: 1,
    reason: "A failed org sync puts the error message in the per-org cron result. CRON_SECRET-only caller, so low exposure. Outside's file scope.",
  },
  "src/lib/quoting/pricing.ts": {
    count: 3,
    reason: "A failed batchUpdateLineItems puts the HubSpot error text in the write chunk and the recorded pricing run (FAILED and PARTIAL). The file has another session's uncommitted edits, so it is deferred.",
  },
};

/** Rule 3 hits that wrap an error which is not from HubSpot, so the text is safe to show. Counted like KNOWN_DEBT. */
const NOT_HUBSPOT: Record<string, { count: number; reason: string }> = {
  "src/lib/quoting/pricing-support.ts": { count: 1, reason: "JSON.parse error for the admin-supplied rules override." },
  "src/lib/quoting/rules/evaluate.ts": { count: 1, reason: "Rule-engine error for an admin-authored section rule." },
  "src/lib/quoting/rules/pricing.ts": { count: 1, reason: "Rule-engine error for an admin-authored pricing rule." },
};
const LISTED: Record<string, { count: number; reason: string }> = { ...KNOWN_DEBT, ...NOT_HUBSPOT };

/** Replaces comments with spaces so offsets stay aligned. */
export function blankComments(src: string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '"' || c === "'" || c === "`") {
      const end = skipString(src, i);
      out += src.slice(i, end);
      i = end;
    } else if (c === "/" && n === "/") {
      const end = src.indexOf("\n", i);
      const stop = end === -1 ? src.length : end;
      out += " ".repeat(stop - i);
      i = stop;
    } else if (c === "/" && n === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Index just past the string literal starting at i. Template `${}` parts are skipped as code. */
function skipString(src: string, i: number): number {
  const q = src[i];
  let j = i + 1;
  while (j < src.length) {
    const c = src[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (q === "`" && c === "$" && src[j + 1] === "{") {
      j = findClose(src, j + 1) + 1;
      continue;
    }
    if (c === q) return j + 1;
    j++;
  }
  return src.length;
}

/** Index of the bracket that closes the one at `open`. */
export function findClose(src: string, open: number): number {
  const pairs: Record<string, string> = { "(": ")", "{": "}", "[": "]" };
  const stack: string[] = [pairs[src[open]]];
  let j = open + 1;
  while (j < src.length && stack.length > 0) {
    const c = src[j];
    if (c === '"' || c === "'" || c === "`") {
      j = skipString(src, j);
      continue;
    }
    if (pairs[c]) stack.push(pairs[c]);
    else if (c === stack[stack.length - 1]) stack.pop();
    if (stack.length === 0) return j;
    j++;
  }
  return src.length - 1;
}

/** Blanks string literal text (keeping template `${}` expressions) so words inside copy never match. */
function blankStrings(src: string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '"' || c === "'") {
      const end = skipString(src, i);
      out += c + " ".repeat(Math.max(0, end - i - 2)) + c;
      i = end;
    } else if (c === "`") {
      const end = skipString(src, i);
      let k = i + 1;
      out += "`";
      while (k < end - 1) {
        if (src[k] === "\\") {
          out += "  ";
          k += 2;
        } else if (src[k] === "$" && src[k + 1] === "{") {
          const close = findClose(src, k + 1);
          out += src.slice(k, close + 1);
          k = close + 1;
        } else {
          out += " ";
          k++;
        }
      }
      out += "`";
      i = end;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const esc = (s: string) => s.replace(/[$]/g, "\\$");

function leakOf(name: string): RegExp {
  const n = esc(name);
  return new RegExp(
    [
      `(?<![\\w.$])${n}\\s*(?:\\?\\.|\\.)\\s*(?:message|body)\\b`,
      `\\(\\s*${n}\\s+as\\s+[^)]*\\)\\s*(?:\\?\\.|\\.)\\s*(?:message|body)\\b`,
      `\\bString\\(\\s*${n}\\s*\\)`,
      `\\$\\{\\s*${n}\\s*\\}`,
      `(?<![\\w.$])${n}\\s*\\.\\s*toString\\(`,
      `\\berrorMessage\\(\\s*${n}\\s*\\)`,
    ].join("|")
  );
}

const wordOf = (name: string) => new RegExp(`(?<![\\w.$])${esc(name)}(?![\\w$])`);

const UNSAFE_NARROW = new Set(["Error", "HubSpotApiError"]);

/** Innermost `if (...)` in `body` whose branch contains `pos`; returns its condition. */
function enclosingIfCondition(body: string, pos: number): string | null {
  const re = /\bif\s*\(/g;
  let found: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) && m.index < pos) {
    const condOpen = m.index + m[0].length - 1;
    const condClose = findClose(body, condOpen);
    if (condClose >= pos) continue;
    let k = condClose + 1;
    while (/\s/.test(body[k] ?? "")) k++;
    let contains: boolean;
    if (body[k] === "{") {
      contains = findClose(body, k) > pos;
    } else {
      contains = k + statementFrom(body, k).length >= pos;
    }
    if (contains) found = body.slice(condOpen + 1, condClose);
  }
  return found;
}

function isSafelyNarrowed(cond: string | null): boolean {
  if (!cond) return false;
  const classes = [...cond.matchAll(/\binstanceof\s+([A-Za-z_$][\w$]*)/g)].map((x) => x[1]);
  return classes.length > 0 && classes.every((c) => !UNSAFE_NARROW.has(c));
}

/** Statement text from `start` to the next top-level `;`. */
function statementFrom(src: string, start: number): string {
  let j = start;
  while (j < src.length) {
    const c = src[j];
    if (c === '"' || c === "'" || c === "`") {
      j = skipString(src, j);
      continue;
    }
    if (c === "(" || c === "{" || c === "[") {
      j = findClose(src, j) + 1;
      continue;
    }
    if (c === ";" || c === "}") break;
    j++;
  }
  return src.slice(start, j);
}

function responseCalls(body: string): { pos: number; args: string }[] {
  const out: { pos: number; args: string }[] = [];
  const re = /\b(?:Next)?Response\.json\s*\(|\bnew\s+Response\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const open = m.index + m[0].length - 1;
    out.push({ pos: m.index, args: body.slice(open + 1, findClose(body, open)) });
  }
  return out;
}

const stripKeys = (s: string) => s.replace(/([{,]\s*)[A-Za-z_$][\w$]*\s*:/g, "$1");

/** Locals in a catch body that alias the caught error or hold its text; returns a test for leaking text. */
function catchTaint(body: string, ident: string): (text: string) => boolean {
  const decls: { name: string; rhs: string }[] = [];
  const declRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=(?!=)/g;
  let d: RegExpExecArray | null;
  while ((d = declRe.exec(body))) {
    decls.push({ name: d[1], rhs: blankStrings(statementFrom(body, d.index + d[0].length)) });
  }
  const aliases = new Set([ident]);
  const tainted = new Set<string>();
  for (let pass = 0; pass < 3; pass++) {
    for (const { name, rhs } of decls) {
      if ([...aliases].some((a) => leakOf(a).test(rhs)) || [...tainted].some((t) => wordOf(t).test(rhs))) {
        tainted.add(name);
      } else if ([...aliases].some((a) => wordOf(a).test(rhs))) {
        aliases.add(name);
      }
    }
  }
  return (text) => [...aliases].some((a) => leakOf(a).test(text)) || [...tainted].some((t) => wordOf(t).test(text));
}

/** Rule 1: catch blocks that serialize a caught error's message or body. */
export function findCatchLeaks(source: string): { line: number; snippet: string }[] {
  const src = blankComments(source);
  if (!HUBSPOT_SOURCE_RE.test(src)) return [];
  const hits: { line: number; snippet: string }[] = [];
  const catchRe = /\bcatch\s*\(\s*([A-Za-z_$][\w$]*)\s*(?::\s*[\w$]+\s*)?\)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = catchRe.exec(src))) {
    const ident = m[1];
    const open = m.index + m[0].length - 1;
    const close = findClose(src, open);
    const body = src.slice(open + 1, close);
    const leaks = catchTaint(body, ident);

    for (const call of responseCalls(body)) {
      if (!leaks(stripKeys(blankStrings(call.args)))) continue;
      if (isSafelyNarrowed(enclosingIfCondition(body, call.pos))) continue;
      const abs = open + 1 + call.pos;
      hits.push({
        line: src.slice(0, abs).split("\n").length,
        snippet: source.slice(abs, abs + 120).split("\n")[0].trim(),
      });
    }
  }
  return hits;
}

/** Rule 2: response helpers that answer a narrowed HubSpotApiError with its message or body. */
export function findHelperLeaks(source: string): { line: number; snippet: string }[] {
  const src = blankComments(source);
  const hits: { line: number; snippet: string }[] = [];
  const ifRe = /\bif\s*\(\s*([A-Za-z_$][\w$]*)\s+instanceof\s+HubSpotApiError\s*\)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = ifRe.exec(src))) {
    const ident = m[1];
    const open = m.index + m[0].length - 1;
    const body = src.slice(open + 1, findClose(src, open));
    for (const call of responseCalls(body)) {
      if (!leakOf(ident).test(stripKeys(blankStrings(call.args)))) continue;
      const abs = open + 1 + call.pos;
      hits.push({
        line: src.slice(0, abs).split("\n").length,
        snippet: source.slice(abs, abs + 120).split("\n")[0].trim(),
      });
    }
  }
  return hits;
}

/** [start, end) ranges of calls whose callee matches `re` (the regex must end at the open paren). */
function callRanges(src: string, re: RegExp): { start: number; end: number; args: string }[] {
  const out: { start: number; end: number; args: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const open = m.index + m[0].length - 1;
    const close = findClose(src, open);
    out.push({ start: m.index, end: close + 1, args: src.slice(open + 1, close) });
  }
  return out;
}

/** Text of a property value from `start` to the next top-level `,` or closing bracket. */
function valueFrom(src: string, start: number): string {
  let j = start;
  while (j < src.length) {
    const c = src[j];
    if (c === '"' || c === "'" || c === "`") {
      j = skipString(src, j);
      continue;
    }
    if (c === "(" || c === "{" || c === "[") {
      j = findClose(src, j) + 1;
      continue;
    }
    if (c === "," || c === ";" || c === "}" || c === ")" || c === "]") break;
    j++;
  }
  return src.slice(start, j);
}

const WRAP_SINK_RE = /\bnew\s+AttachError\s*\(|\bfailExport\s*\(|\bmark\w*Failed\s*\(/g;
const MESSAGE_PROP_RE = /(?<![\w$.])(?:message|error|attachError|errorMessage)\s*:(?!:)/g;
const SERVER_ONLY_RE = /\bconsole\.\w+\s*\(|\blogAuditEvent\s*\(/g;

/** Rule 3: a caught error's text wrapped into a result object, an AttachError or a persisted failure. */
export function findWrappedLeaks(source: string): { line: number; snippet: string }[] {
  const src = blankComments(source);
  const at = new Set<number>();
  for (const call of callRanges(src, /\bnew\s+AttachError\s*\(/g)) {
    if (/\.\s*message\b|\berrorMessage\(|\bString\(/.test(blankStrings(call.args))) at.add(call.start);
  }
  const catchRe = /\bcatch\s*\(\s*([A-Za-z_$][\w$]*)\s*(?::\s*[\w$]+\s*)?\)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = catchRe.exec(src))) {
    const open = m.index + m[0].length - 1;
    const body = src.slice(open + 1, findClose(src, open));
    const leaks = catchTaint(body, m[1]);
    const exempt = [...callRanges(body, new RegExp(SERVER_ONLY_RE.source, "g")), ...responseCalls(body).map((r) => ({ start: r.pos, end: r.pos + r.args.length + 20 }))];
    const inExempt = (pos: number) => exempt.some((r) => pos >= r.start && pos < r.end);
    for (const call of callRanges(body, new RegExp(WRAP_SINK_RE.source, "g"))) {
      if (leaks(blankStrings(call.args)) && !isSafelyNarrowed(enclosingIfCondition(body, call.start))) at.add(open + 1 + call.start);
    }
    const propRe = new RegExp(MESSAGE_PROP_RE.source, "g");
    let p: RegExpExecArray | null;
    while ((p = propRe.exec(body))) {
      if (inExempt(p.index)) continue;
      if (!leaks(blankStrings(valueFrom(body, p.index + p[0].length)))) continue;
      if (isSafelyNarrowed(enclosingIfCondition(body, p.index))) continue;
      at.add(open + 1 + p.index);
    }
  }
  return [...at]
    .sort((a, b) => a - b)
    .map((abs) => ({ line: src.slice(0, abs).split("\n").length, snippet: source.slice(abs, abs + 120).split("\n")[0].trim() }));
}

function walk(dir: string, accept: (f: string) => boolean, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, accept, out);
    else if (accept(full)) out.push(full);
  }
  return out;
}

function scan(): Record<string, { line: number; snippet: string }[]> {
  const result: Record<string, { line: number; snippet: string }[]> = {};
  const rel = (f: string) => path.relative(ROOT, f).split(path.sep).join("/");
  const add = (f: string, hits: { line: number; snippet: string }[]) => {
    if (hits.length) result[rel(f)] = [...(result[rel(f)] ?? []), ...hits];
  };
  for (const f of walk(path.join(ROOT, "src/app/api"), (f) => f.endsWith(`${path.sep}route.ts`))) {
    const text = fs.readFileSync(f, "utf8");
    add(f, findCatchLeaks(text));
    if (HUBSPOT_SOURCE_RE.test(blankComments(text))) add(f, findWrappedLeaks(text));
  }
  const isHelper = (f: string) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f);
  for (const f of walk(path.join(ROOT, "src/lib"), isHelper)) {
    const text = fs.readFileSync(f, "utf8");
    if (rel(f).startsWith("src/lib/quoting/")) add(f, findWrappedLeaks(text));
    if (!text.includes("HubSpotApiError") || !/Response\.json|new\s+Response\s*\(/.test(text)) continue;
    add(f, findHelperLeaks(text));
  }
  return result;
}

describe("HubSpot error-leak guard", () => {
  const found = scan();

  it("no route or response helper serializes a caught HubSpot error outside KNOWN_DEBT", () => {
    const unlisted = Object.entries(found)
      .filter(([file, hits]) => hits.length > (LISTED[file]?.count ?? 0))
      .map(([file, hits]) => `${file}\n${hits.map((h) => `  L${h.line}: ${h.snippet}`).join("\n")}`);
    expect(
      unlisted,
      `Answer HubSpot failures with a fixed message (map with mapHubSpotError) and log the real error server-side:\n${unlisted.join("\n")}`
    ).toEqual([]);
  });

  it("KNOWN_DEBT and NOT_HUBSPOT match the scan exactly so fixed sites are removed from the list", () => {
    const stale = Object.entries(LISTED)
      .filter(([file, debt]) => (found[file]?.length ?? 0) !== debt.count)
      .map(([file, debt]) => `${file}: listed ${debt.count}, found ${found[file]?.length ?? 0}`);
    expect(stale).toEqual([]);
  });

  it("the renewals create route, the quoting errorResponse helper and the PDF export path are clean", () => {
    expect(found["src/app/api/renewals/create/route.ts"] ?? []).toEqual([]);
    expect(found["src/lib/quoting/route-support.ts"] ?? []).toEqual([]);
    expect(found["src/lib/quoting/pdf/export.ts"] ?? []).toEqual([]);
    expect(found["src/lib/quoting/pdf/attach.ts"] ?? []).toEqual([]);
    expect(found["src/app/api/quoting/export/route.ts"] ?? []).toEqual([]);
    expect(found["src/app/api/quoting/export/retry-attach/route.ts"] ?? []).toEqual([]);
  });

  it("self-test: flags a synthetic offender and passes its fixed and narrowed forms", () => {
    const head = `import { HubSpotClient } from "@/lib/hubspot/client";\n`;
    const offender = `${head}export async function POST() {
  try { await new HubSpotClient("t").createObject("deals", {}); }
  catch (err) {
    const errorMessage = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}`;
    const direct = `${head}try { x(); } catch (e: unknown) { return NextResponse.json({ error: String(e) }); }`;
    const body = `${head}try { x(); } catch (error) { return Response.json({ detail: (error as HubSpotApiError).body }); }`;
    const fixed = `${head}try { x(); } catch (err) {
  const mapped = mapHubSpotError(err);
  console.error("[x] failed", err);
  if (mapped instanceof HubSpotReconnectRequiredError) {
    return NextResponse.json({ error: mapped.message, missingScopes: mapped.missingScopes }, { status: 409 });
  }
  return NextResponse.json({ error: "Could not create the renewal in HubSpot." }, { status: 502 });
}`;
    const narrowedUnsafe = `${head}try { x(); } catch (err) {
  if (err instanceof HubSpotApiError) return NextResponse.json({ error: err.message });
}`;
    const noHubSpot = `try { x(); } catch (err) { return NextResponse.json({ error: (err as Error).message }); }`;
    const helper = `export function errorResponse(err: unknown) {
  if (err instanceof HubSpotApiError) {
    return NextResponse.json({ error: err.message, code: "hubspot_error" }, { status: 502 });
  }
}`;

    expect(findCatchLeaks(offender)).toHaveLength(1);
    expect(findCatchLeaks(direct)).toHaveLength(1);
    expect(findCatchLeaks(body)).toHaveLength(1);
    expect(findCatchLeaks(narrowedUnsafe)).toHaveLength(1);
    expect(findCatchLeaks(fixed)).toEqual([]);
    expect(findCatchLeaks(noHubSpot)).toEqual([]);
    expect(findHelperLeaks(helper)).toHaveLength(1);
    expect(findHelperLeaks(helper.replace("err.message", '"HubSpot returned an error."'))).toEqual([]);
    const rawResponse = `${head}try { x(); } catch (err) { return new Response(JSON.stringify({ error: err.message }), { status: 500 }); }`;
    expect(findCatchLeaks(rawResponse)).toHaveLength(1);
  });

  it("self-test: Rule 3 flags a caught error's text wrapped into results, AttachErrors and persisted failures", () => {
    const failExport = `try { x(); } catch (err) {
  return failExport(orgId, buildId, "deal_context_unavailable", \`The deal could not be read: \${errorMessage(err)}\`);
}`;
    const attach = `try { x(); } catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  throw new AttachError("auth", message, 1);
}`;
    const exhausted = `throw new AttachError("attach_failed", lastError instanceof Error ? lastError.message : String(lastError), 3);`;
    const result = `try { x(); } catch (e) { return { ok: false, message: \`Upload failed: \${e.message}\` }; }`;
    const fixed = `try { x(); } catch (err) {
  console.error("[export] deal read failed", { error: errorMessage(err) });
  await logAuditEvent({ changes: { errorMessage: err.message } });
  return failExport(orgId, buildId, "deal_context_unavailable", "The deal could not be read from HubSpot.");
}`;
    const narrowed = `try { x(); } catch (err) { if (err instanceof LastQuoteError) return { error: err.message }; throw err; }`;

    expect(findWrappedLeaks(failExport)).toHaveLength(1);
    expect(findWrappedLeaks(attach)).toHaveLength(1);
    expect(findWrappedLeaks(exhausted)).toHaveLength(1);
    expect(findWrappedLeaks(result)).toHaveLength(1);
    expect(findWrappedLeaks(fixed)).toEqual([]);
    expect(findWrappedLeaks(narrowed)).toEqual([]);
  });
});
