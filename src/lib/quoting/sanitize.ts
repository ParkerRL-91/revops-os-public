/**
 * Dependency-light HTML sanitizer for admin-authored QuoteSection bodies.
 *
 * QuoteSection.body is rendered raw (dangerouslySetInnerHTML) in the builder
 * preview and frozen onto HubSpot quotes, so once it becomes user-writable it
 * is a stored-XSS surface (see the schema doc comment). Every write path MUST
 * pass the body through sanitizeSectionHtml first.
 *
 * Strategy: an allowlist of inert formatting tags. Dangerous elements are
 * dropped together with their content; any other unknown tag is unwrapped
 * (dropped while keeping its text). On allowed tags, only an allowlist of
 * attributes survives, and URL attributes are checked against a safe-protocol
 * allowlist so `javascript:`/`data:` payloads cannot ride in on an href.
 *
 * Pure string operations only — safe to run on the server and in the browser
 * (the editor previews the sanitized result).
 */

const ALLOWED_TAGS = new Set([
  "p", "br", "hr", "span", "div",
  "strong", "b", "em", "i", "u", "s", "small", "sub", "sup",
  "ul", "ol", "li",
  "h1", "h2", "h3", "h4", "h5", "h6",
  "blockquote", "code", "pre",
  "a",
  "table", "thead", "tbody", "tfoot", "tr", "td", "th",
]);

const VOID_TAGS = new Set(["br", "hr"]);

// Tags whose entire subtree is removed — text inside them is never safe copy.
const DANGEROUS_TAGS =
  "script|style|iframe|object|embed|noscript|template|svg|math|link|meta|base|form|input|button|textarea|select|option|title|head";

const ALLOWED_ATTRS: Record<string, Set<string>> = {
  a: new Set(["href", "title"]),
};

/**
 * Author-formatting classes the section editor emits. Class names are
 * inert — they only select rules in the shared look stylesheet
 * (lib/quoting/quote-looks.ts) — but only this exact set survives so a body can
 * never borrow app or document-structure classes. A `class` attribute is
 * rewritten to its allowed tokens and dropped when none remain.
 */
const ALLOWED_CLASSES = new Set([
  "q-align-left", "q-align-center", "q-align-right",
  "q-size-small", "q-size-large",
  "q-color-accent", "q-color-muted",
  "q-highlight", "q-highlight-yellow",
  "q-font-sans", "q-font-serif", "q-font-mono",
]);

const URL_ATTRS = new Set(["href"]);
const SAFE_URL = /^(https?:|mailto:|tel:|#|\/|\.\/|\.\.\/)/i;

function sanitizeUrl(value: string): string | null {
  const trimmed = value.trim();
  // Strip control/whitespace chars that can smuggle a scheme (e.g. "java\tscript:").
  const collapsed = trimmed.replace(/[\u0000-\u0020]+/g, "");
  return SAFE_URL.test(collapsed) ? trimmed : null;
}

// Only a BARE ampersand is escaped — one that does not already begin an entity.
// Escaping every "&" meant each save re-encoded the previous save's output, so
// a href like "?a=1&b=2" became "&amp;amp;…" and corrupted a little further
// every time an admin edited the section.
const BARE_AMP = /&(?!(?:[a-zA-Z][a-zA-Z0-9]{1,31}|#\d{1,7}|#[xX][0-9a-fA-F]{1,6});)/g;

function escapeAttr(value: string): string {
  return value
    .replace(BARE_AMP, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function sanitizeAttrs(tag: string, rawAttrs: string): string {
  const allowed = ALLOWED_ATTRS[tag];
  const out: string[] = [];
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(rawAttrs)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[3] ?? match[4] ?? match[5] ?? "";
    if (name === "class") {
      const kept = value
        .split(/\s+/)
        .filter((token) => ALLOWED_CLASSES.has(token));
      if (kept.length) out.push(`class="${escapeAttr(kept.join(" "))}"`);
      continue;
    }
    if (!allowed?.has(name)) continue;
    if (URL_ATTRS.has(name)) {
      const safe = sanitizeUrl(value);
      if (safe === null) continue;
      out.push(`${name}="${escapeAttr(safe)}"`);
    } else {
      out.push(`${name}="${escapeAttr(value)}"`);
    }
  }
  return out.length ? " " + out.join(" ") : "";
}

export function sanitizeSectionHtml(input: string | null | undefined): string {
  if (!input) return "";
  let html = String(input);

  html = html.replace(/<!--[\s\S]*?-->/g, "");
  // Remove dangerous elements with their content, including unclosed ones.
  html = html.replace(new RegExp(`<(${DANGEROUS_TAGS})\\b[\\s\\S]*?<\\/\\1\\s*>`, "gi"), "");
  html = html.replace(new RegExp(`<\\/?(${DANGEROUS_TAGS})\\b[^>]*>`, "gi"), "");

  return rewriteTags(html);
}

/**
 * Rewrites every tag-like construct, emitting only allowlisted tags with
 * allowlisted attributes and dropping everything else.
 *
 * This is a scan rather than a `String.replace`, because replace is FAIL-OPEN:
 * text the pattern cannot match is passed through untouched. The previous
 * pattern required each attribute region to be quote-balanced, so a tag
 * carrying an unpaired quote matched nothing and was emitted verbatim —
 * `<p ' onmouseover="...">` survived with its handler intact, which is stored
 * XSS on a body any rep can author. A scan has no "no match" case: anything it
 * does not recognize is dropped.
 *
 * Linear, with no backtracking, so a hostile body cannot stall the renderer.
 */
function rewriteTags(html: string): string {
  const TAG_START = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)/;
  let out = "";
  let i = 0;

  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);

    const start = TAG_START.exec(html.slice(lt, lt + 64));
    if (!start) {
      // A bare "<" in prose ("5 < 6"). Browsers do not open a tag here either.
      out += "<";
      i = lt + 1;
      continue;
    }

    // Walk to the ">" that closes this tag. A quote only opens an attribute
    // value when it follows "=", which is how a real parser reads it — treating
    // every quote as a delimiter would let a stray one swallow the document.
    let j = lt + start[0].length;
    let quote: string | null = null;
    let sawEquals = false;
    for (; j < html.length; j++) {
      const ch = html[j];
      if (quote) {
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "=") {
        sawEquals = true;
        continue;
      }
      if ((ch === '"' || ch === "'") && sawEquals) {
        quote = ch;
        sawEquals = false;
        continue;
      }
      if (ch === ">") break;
      if (!/\s/.test(ch)) sawEquals = false;
    }
    if (j >= html.length) break; // unterminated tag: drop it and the rest

    const name = start[2].toLowerCase();
    if (ALLOWED_TAGS.has(name)) {
      if (start[1]) {
        out += `</${name}>`;
      } else {
        const attrs = sanitizeAttrs(name, html.slice(lt + start[0].length, j));
        out += VOID_TAGS.has(name) ? `<${name}${attrs} />` : `<${name}${attrs}>`;
      }
    }
    i = j + 1;
  }

  return out;
}
