/**
 * Bundled document fonts. The quote "looks" (lib/quoting/quote-looks.ts)
 * reference these families by name; they must exist as real @font-face rules for
 * the document on both surfaces — canvas (url from public/fonts) and PDF (base64,
 * built in pdf.ts). Pure/client-safe; the base64 embedding lives in pdf.ts (fs).
 */

/** Self-hosted faces under public/fonts. Variable files use a weight range. */
export const DOCUMENT_FONTS = [
  { family: "Space Grotesk", file: "SpaceGrotesk.woff2", weight: "300 700" },
  { family: "Fraunces", file: "Fraunces.woff2", weight: "100 900" },
  { family: "JetBrains Mono", file: "JetBrainsMono.woff2", weight: "100 800" },
  { family: "IBM Plex Sans", file: "IBMPlexSans-400.woff2", weight: "400" },
  { family: "IBM Plex Sans", file: "IBMPlexSans-500.woff2", weight: "500" },
  { family: "IBM Plex Sans", file: "IBMPlexSans-600.woff2", weight: "600" },
  { family: "IBM Plex Sans", file: "IBMPlexSans-700.woff2", weight: "700" },
  { family: "IBM Plex Mono", file: "IBMPlexMono-400.woff2", weight: "400" },
  { family: "IBM Plex Mono", file: "IBMPlexMono-700.woff2", weight: "700" },
] as const;

/** One @font-face rule. `src` is a full CSS source token (a quoted url() arg). */
export function fontFaceBlock(family: string, weight: string, src: string): string {
  return `@font-face{font-family:"${family}";src:url(${src}) format("woff2");font-weight:${weight};font-style:normal;font-display:swap;}`;
}

/** @font-face rules for the canvas, pointing at the public /fonts URLs. */
export function canvasFontFaceCss(): string {
  return DOCUMENT_FONTS.map((f) => fontFaceBlock(f.family, f.weight, `"/fonts/${f.file}"`)).join("\n");
}
