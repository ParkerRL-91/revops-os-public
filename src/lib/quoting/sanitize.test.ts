/**
 * Section-body sanitizer: the fixed q-* author-formatting
 * classes survive, everything else on `class` is stripped, and the editor's
 * formatting classes all have rules in the shared look stylesheet so canvas and
 * PDF render them identically.
 */
import { describe, it, expect } from "vitest";
import { sanitizeSectionHtml } from "./sanitize";
import { looksStylesheet } from "./quote-looks";

const FORMATTING_CLASSES = [
  "q-align-left", "q-align-center", "q-align-right",
  "q-size-small", "q-size-large",
  "q-color-accent", "q-color-muted",
  "q-highlight", "q-highlight-yellow",
  "q-font-sans", "q-font-serif", "q-font-mono",
];

describe("sanitizeSectionHtml class handling", () => {
  it("keeps the author-formatting classes on allowed tags", () => {
    const input = '<p class="q-align-center"><span class="q-color-accent q-size-large">Big</span></p>';
    expect(sanitizeSectionHtml(input)).toBe(input);
  });

  it("strips unknown classes and drops an emptied class attribute", () => {
    expect(sanitizeSectionHtml('<p class="evil q-align-right">x</p>')).toBe(
      '<p class="q-align-right">x</p>',
    );
    expect(sanitizeSectionHtml('<p class="quote look-brut q-sheading">x</p>')).toBe("<p>x</p>");
  });

  it("still refuses style attributes and unsafe URLs", () => {
    expect(sanitizeSectionHtml('<p style="color:red">x</p>')).toBe("<p>x</p>");
    expect(sanitizeSectionHtml('<a href="javascript:alert(1)" class="q-highlight">x</a>')).toBe(
      '<a class="q-highlight">x</a>',
    );
  });

  it("every formatting class the editor can emit survives and has a stylesheet rule", () => {
    const css = looksStylesheet();
    for (const cls of FORMATTING_CLASSES) {
      expect(sanitizeSectionHtml(`<span class="${cls}">x</span>`)).toBe(`<span class="${cls}">x</span>`);
      expect(css).toContain(`.${cls}`);
    }
  });
});

// A tag the sanitizer cannot parse must be DROPPED, never passed through. The
// first implementation matched tags with a regex and relied on String.replace,
// which leaves non-matching text untouched — so a tag carrying an unpaired
// quote was emitted verbatim with its event handlers intact. Any rep can author
// a custom section body, and it renders via dangerouslySetInnerHTML.
describe("sanitizeSectionHtml — attribute escaping is idempotent", () => {
  it("does not re-escape an ampersand that already begins an entity", () => {
    // Section bodies are re-sanitized on every save, so escaping every "&"
    // compounded: a query string went &amp; -> &amp;amp; -> ... and the link in
    // the customer's contract corrupted a little further each time.
    const once = sanitizeSectionHtml('<a href="https://x.test/?a=1&b=2">link</a>');
    expect(once).toBe('<a href="https://x.test/?a=1&amp;b=2">link</a>');
    expect(sanitizeSectionHtml(once)).toBe(once);
    expect(sanitizeSectionHtml(sanitizeSectionHtml(once))).toBe(once);
  });

  it("still escapes a bare ampersand, and quotes and angle brackets", () => {
    expect(sanitizeSectionHtml('<a href="https://x.test/?a=1&b=2&c=3">x</a>')).toBe(
      '<a href="https://x.test/?a=1&amp;b=2&amp;c=3">x</a>',
    );
    expect(sanitizeSectionHtml('<a href="https://x.test/?q=a&#38;b">x</a>')).toBe(
      '<a href="https://x.test/?q=a&#38;b">x</a>',
    );
  });
});

describe("sanitizeSectionHtml — malformed tags fail closed", () => {
  const handlerSurvives = (html: string) => /on[a-z]+\s*=/i.test(sanitizeSectionHtml(html));

  it.each([
    [`<p ' onmouseover="alert(1)">Payment terms</p>`],
    [`<a ' onmouseover=alert(1)>hover</a>`],
    [`<p " onmouseover=alert(1)>hover</p>`],
    [`<b title=" ><a href=x onmouseover=alert(1)>hover</a>`],
    [`<div ''' onclick=alert(1)>x</div>`],
    [`<p onmouseover=alert(1)`],
  ])("drops the handler in %s", (html) => {
    expect(handlerSurvives(html)).toBe(false);
  });

  it("does not let a stray quote swallow the rest of the document", () => {
    expect(sanitizeSectionHtml(`<p ' onmouseover=alert(1)>text</p><p class='q-highlight'>legit</p>`)).toBe(
      `<p>text</p><p class="q-highlight">legit</p>`,
    );
  });

  it("drops an unterminated tag rather than emitting it raw", () => {
    expect(sanitizeSectionHtml(`<p>ok</p><p onmouseover=alert(1)`)).toBe("<p>ok</p>");
  });

  it("still leaves a less-than sign in prose alone", () => {
    expect(sanitizeSectionHtml("<p>5 < 6 and 7 > 3</p>")).toBe("<p>5 < 6 and 7 > 3</p>");
  });

  it("does not truncate a quoted attribute value at a greater-than sign", () => {
    // The ">" belongs to the value, so the tag must not end there; it comes
    // back escaped, which is how it should be written into HTML.
    expect(sanitizeSectionHtml('<a href="https://x.test/?a=1>2" title="a>b">link</a>')).toBe(
      '<a href="https://x.test/?a=1&gt;2" title="a&gt;b">link</a>',
    );
  });
});
