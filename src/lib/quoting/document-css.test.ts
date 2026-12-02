/**
 * Bundled document fonts + the shared look stylesheet. The canvas
 * font-face points at public /fonts URLs (no base64 bloat client-side), the
 * families match the stacks the looks reference, and every look has a theme
 * block in the stylesheet.
 */
import { describe, it, expect } from "vitest";
import { DOCUMENT_FONTS, canvasFontFaceCss } from "./document-css";
import { LOOK_KEYS, looksStylesheet } from "./quote-looks";

describe("document fonts", () => {
  it("declares every bundled family for the canvas from public /fonts URLs", () => {
    const css = canvasFontFaceCss();
    for (const font of DOCUMENT_FONTS) {
      expect(css).toContain(`font-family:"${font.family}"`);
      expect(css).toContain(`url("/fonts/${font.file}")`);
    }
    expect(css).not.toContain("base64,");
  });

  it("bundles the families the looks reference", () => {
    const families = new Set<string>(DOCUMENT_FONTS.map((f) => f.family));
    for (const family of ["Space Grotesk", "Fraunces", "JetBrains Mono", "IBM Plex Sans", "IBM Plex Mono"]) {
      expect(families.has(family)).toBe(true);
    }
  });
});

describe("look stylesheet", () => {
  it("defines the base document and a theme block for every look", () => {
    const css = looksStylesheet();
    expect(css).toContain(".quote");
    expect(css).toContain(".q-table");
    for (const key of LOOK_KEYS) expect(css).toContain(`.look-${key}`);
  });
});
