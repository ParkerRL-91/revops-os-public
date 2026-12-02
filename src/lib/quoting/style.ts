/**
 * Quote style config. A template carries a look-and-feel a
 * rep may override per quote: a document LOOK (one of the ten in
 * lib/quoting/quote-looks.ts), an accent color (one of the fixed palette or a
 * custom hex), and whether the brand block shows. (`font` and `compact` remain
 * in the shape for stored-payload compatibility but no longer affect the render —
 * each look defines its own typography and rhythm.)
 *
 * The look is applied purely by a class (`quote look-<key>`) plus a single
 * `--accent`; the four derived shades are precomputed here and injected on the
 * document root, so the SAME base stylesheet + theme block renders each look
 * identically on the canvas and in the exported PDF, with no CSS color-mix
 * dependency. Framework-agnostic (pure data) — safe on the server and client.
 */

import { LOOK_KEYS, type LookKey } from "./quote-looks";

/** The five accent colors the Style tab offers. The first is the default. */
export const STYLE_ACCENTS = ["#2563eb", "#0f766e", "#7c3aed", "#b91c1c", "#c2410c"] as const;

export type StyleFont = "sans" | "serif";

/** The document looks. The first is the default. */
export const STYLE_PRESETS = LOOK_KEYS;
export type StylePreset = LookKey;

export interface QuotingStyleValues {
  /** Document look. Defaults to "ledger". */
  preset: StylePreset;
  /** Accent hex — one of STYLE_ACCENTS. */
  accent: string;
  /** Optional custom accent hex (#rrggbb); when set it wins over `accent`. */
  customAccent?: string;
  /** Retained for payload compatibility; no longer affects the render. */
  font: StyleFont;
  showLogo: boolean;
  /** Retained for payload compatibility; no longer affects the render. */
  compact: boolean;
}

/** Legacy export kept for lib/quoting/index.ts; looks now define their own fonts. */
export const FONT_STACKS: Record<StyleFont, string> = {
  sans: `'IBM Plex Sans', system-ui, sans-serif`,
  serif: `Georgia, Cambria, "Times New Roman", Times, serif`,
};

export function defaultStyle(): QuotingStyleValues {
  return { preset: "ledger", accent: STYLE_ACCENTS[0], font: "sans", showLogo: true, compact: false };
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * Coerces an untrusted styleConfig (template default or per-quote payload) into
 * concrete values, falling back to the default for anything missing or invalid.
 * An accent outside the palette is dropped; a custom accent is kept only when a
 * valid #rrggbb hex. Legacy stored styles whose preset is no longer a known look
 * normalize to the default look, staying backward compatible.
 */
export function normalizeStyle(raw: unknown): QuotingStyleValues {
  const base = defaultStyle();
  if (!raw || typeof raw !== "object") return base;
  const input = raw as Record<string, unknown>;
  const accent =
    typeof input.accent === "string" && (STYLE_ACCENTS as readonly string[]).includes(input.accent)
      ? input.accent
      : base.accent;
  const preset: StylePreset =
    typeof input.preset === "string" && (STYLE_PRESETS as readonly string[]).includes(input.preset)
      ? (input.preset as StylePreset)
      : base.preset;
  const customAccent =
    typeof input.customAccent === "string" && HEX_RE.test(input.customAccent)
      ? input.customAccent.toLowerCase()
      : undefined;
  const font: StyleFont = input.font === "serif" ? "serif" : "sans";
  return {
    preset,
    accent,
    ...(customAccent ? { customAccent } : {}),
    font,
    showLogo: typeof input.showLogo === "boolean" ? input.showLogo : base.showLogo,
    compact: typeof input.compact === "boolean" ? input.compact : base.compact,
  };
}

/** The accent actually rendered: the custom hex when set, else the swatch. */
export function effectiveAccent(style: QuotingStyleValues): string {
  return style.customAccent ?? style.accent;
}

// ── Color math (accent-shade derivation + contrast feedback) ──────────────────

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function rgbToHex(rgb: [number, number, number]): string {
  return "#" + rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0")).join("");
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio of white text over the given color. */
export function contrastWithWhite(hex: string): number {
  const l = relativeLuminance(hexToRgb(hex));
  return 1.05 / (l + 0.05);
}

/** Mixes a color toward white by `ratio` (0 = unchanged, 1 = white). */
function mixWhite(hex: string, ratio: number): string {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex([r + (255 - r) * ratio, g + (255 - g) * ratio, b + (255 - b) * ratio]);
}

/** Mixes a color toward black by `ratio` (0 = unchanged, 1 = black). */
function mixBlack(hex: string, ratio: number): string {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex([r * (1 - ratio), g * (1 - ratio), b * (1 - ratio)]);
}

const CONTRAST_TARGET = 4.5;

/**
 * A variant of the accent dark enough that white text clears ~4.5:1, by scaling
 * toward black. Kept for callers/tests; the looks themselves reverse text on
 * `--accent-deep` (a fixed darken) which is derived in styleCssVars.
 */
export function accentOnDark(hex: string): string {
  let rgb = hexToRgb(hex);
  let current = hex;
  for (let i = 0; i < 24 && contrastWithWhite(current) < CONTRAST_TARGET; i += 1) {
    rgb = [rgb[0] * 0.9, rgb[1] * 0.9, rgb[2] * 0.9];
    current = rgbToHex(rgb);
  }
  return current;
}

/** Whether white-on-accent fails the contrast target (drives picker feedback). */
export function accentNeedsDarkening(hex: string): boolean {
  return contrastWithWhite(hex) < CONTRAST_TARGET;
}

/**
 * The accent shades the base stylesheet consumes, precomputed to match the
 * design's color-mix derivations (strong = darken 30%, deep = darken 46%,
 * tint = accent 14% on white, soft = accent 7% on white). Injected on the
 * document root so no CSS color-mix support is required in the PDF engine.
 */
export function styleCssVars(style: QuotingStyleValues): Record<string, string> {
  const accent = effectiveAccent(style);
  return {
    "--accent": accent,
    "--accent-strong": mixBlack(accent, 0.3),
    "--accent-deep": mixBlack(accent, 0.46),
    "--accent-tint": mixWhite(accent, 0.86),
    "--accent-soft": mixWhite(accent, 0.93),
  };
}

/** Serializes the accent variables into an inline `style` string for the root. */
export function styleCssVarString(style: QuotingStyleValues): string {
  return Object.entries(styleCssVars(style))
    .map(([key, value]) => `${key}: ${value};`)
    .join(" ");
}

/** The classes that select the base document + a look (canvas + PDF root). */
export function presetClass(style: QuotingStyleValues): string {
  return `quote look-${style.preset}`;
}
