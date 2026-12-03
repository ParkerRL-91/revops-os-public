/**
 * Quote document "looks" — the professional 10-look design system
 * (every value here is intentional).
 *
 * The model: ONE base stylesheet over a fixed `.q-*` document structure, plus a
 * per-look theme block (`.look-<key>`) that overrides a subset of CSS variables.
 * A quote sets a single `--accent`; the four derived shades are precomputed in
 * JS (lib/quoting/style.ts styleCssVars) and injected on the root, so we don't
 * depend on CSS color-mix in the PDF's Chromium. The canvas injects
 * BASE_CSS + LOOK_CSS via a <style>; the PDF appends the same strings. Fonts are
 * bundled locally and declared in lib/quoting/document-css.ts. Pure/client-safe.
 */

export const LOOK_KEYS = [
  "ledger",
  "masthead",
  "statute",
  "signal",
  "formal",
  "terminal",
  "folio",
  "column",
  "brut",
  "gazette",
] as const;
export type LookKey = (typeof LOOK_KEYS)[number];

export const LOOK_META: Record<LookKey, { label: string; blurb: string }> = {
  ledger: { label: "Ledger", blurb: "Precise, trustworthy invoice — for renewals and finance-led deals where the number is the message." },
  masthead: { label: "Masthead", blurb: "Editorial and confident — for executive proposals where the first impression carries weight." },
  statute: { label: "Statute", blurb: "Formal and dense — for license agreements and long contracts that must stay legible over many pages." },
  signal: { label: "Signal", blurb: "Modern and direct — for SaaS and technology buyers who expect a product-grade document." },
  formal: { label: "Formal", blurb: "Calm, report-like authority — for regulated industries and enterprise deals that should read like a report." },
  terminal: { label: "Terminal", blurb: "Technical and exact — for developer tools, infrastructure, and usage-based deals." },
  folio: { label: "Folio", blurb: "Quiet luxury — for high-value enterprise deals where understatement signals confidence." },
  column: { label: "Column", blurb: "Structured and navigable — for long, multi-section quotes that benefit from a visual spine." },
  brut: { label: "Brut", blurb: "Loud and structural — for bold, design-forward brands where the document is a statement." },
  gazette: { label: "Gazette", blurb: "Broadsheet editorial — for storytelling proposals with printed-publication character." },
};

/**
 * Base stylesheet. Sizes are px against an
 * 816×1056 US-Letter page at 96dpi with 64px top/bottom, 60px side padding.
 * The `--accent-*` color-mix lines are documented fallbacks; the renderer
 * injects precomputed shades on the root, which win.
 */
export const BASE_CSS = `
.quote{
  --accent:#2563eb;
  --accent-strong: color-mix(in srgb, var(--accent), #000 30%);
  --accent-deep:   color-mix(in srgb, var(--accent), #000 46%);
  --accent-tint:   color-mix(in srgb, var(--accent) 14%, #fff);
  --accent-soft:   color-mix(in srgb, var(--accent) 7%, #fff);
  --ink:#1b1c1e; --muted:#6a6e75; --hair:#e5e7eb; --hair-strong:#c7cbd1;
  --body-font:'IBM Plex Sans', system-ui, sans-serif;
  --display-font:'IBM Plex Sans', system-ui, sans-serif;
  --fig-font:'IBM Plex Sans', system-ui, sans-serif;
  --lh:1.55; --section-gap:26px; --body-color:#33353a;

  width:816px; min-height:1056px; box-sizing:border-box;
  padding:64px 60px; background:#fff; color:var(--ink);
  font-family:var(--body-font); font-size:13.2px; line-height:var(--lh);
  -webkit-font-smoothing:antialiased; text-rendering:optimizeLegibility;
  position:relative; overflow:hidden;
}
.quote *{ box-sizing:border-box; }

/* company logo (letterhead), sits above the brand block */
.q-logo{ margin:0 0 var(--logo-mb,18px); }
.q-logo img{
  max-height:var(--logo-maxh,52px); max-width:100%; width:auto; height:auto;
  display:block;
}

/* brand */
.q-brand{
  display:inline-block; font-family:var(--brand-font,var(--display-font));
  font-weight:var(--brand-weight,600); font-size:var(--brand-size,15px);
  letter-spacing:var(--brand-tracking,.01em); text-transform:var(--brand-transform,none);
  color:var(--brand-color,var(--ink)); border:var(--brand-border,1.5px solid var(--hair-strong));
  background:var(--brand-bg,transparent); padding:var(--brand-pad,8px 14px);
  border-radius:var(--brand-radius,3px); line-height:1.1;
}
/* title */
.q-titlewrap{ margin:var(--title-mt,22px) 0 var(--title-mb,26px); }
.q-title{
  margin:0; font-family:var(--title-font,var(--display-font));
  font-weight:var(--title-weight,600); font-size:var(--title-size,30px);
  line-height:var(--title-lh,1.08); letter-spacing:var(--title-tracking,-.01em);
  text-transform:var(--title-transform,none); text-align:var(--title-align,left);
  color:var(--title-color,var(--ink)); background:var(--title-bg,transparent);
  padding:var(--title-pad,0); border-radius:var(--title-radius,0); text-wrap:balance;
}
/* header fields */
.q-fields{
  display:grid; grid-template-columns:repeat(3,1fr); gap:14px 26px;
  margin-bottom:var(--section-gap); padding:14px 0;
  border-top:var(--fields-border-top,1px solid var(--hair));
  border-bottom:var(--fields-border-bottom,1px solid var(--hair));
}
.q-field{ display:flex; flex-direction:column; gap:3px; text-align:var(--fields-align,left); }
.q-flabel{
  font-size:9px; letter-spacing:var(--flabel-tracking,.09em);
  text-transform:var(--flabel-transform,uppercase); color:var(--flabel-color,var(--muted));
  font-weight:600; font-family:var(--flabel-font,var(--body-font));
}
.q-fval{ font-size:12.5px; color:var(--ink); }
/* table */
.q-table{ width:100%; border-collapse:collapse; margin-bottom:var(--section-gap); font-size:12px; }
.q-th{
  text-align:left; font-family:var(--th-font,var(--body-font)); font-weight:var(--th-weight,600);
  font-size:var(--th-size,9px); letter-spacing:var(--th-tracking,.08em);
  text-transform:var(--th-transform,uppercase); color:var(--th-color,var(--muted));
  background:var(--th-fill,transparent); padding:var(--th-pad,9px 10px);
  border-bottom:var(--th-border,1.5px solid var(--ink));
}
.q-th-num{ text-align:right; }
.q-cell{ padding:var(--cell-pad,10px 10px); border-bottom:var(--row-border,1px solid var(--hair)); vertical-align:top; }
.q-row:nth-child(even) .q-cell{ background:var(--row-stripe,transparent); }
.q-item{ display:block; font-weight:600; color:var(--ink); }
.q-desc{ display:block; color:var(--muted); font-size:10.5px; margin-top:2px; max-width:36ch; line-height:1.4; }
.q-num{ text-align:right; font-family:var(--fig-font,var(--body-font)); font-variant-numeric:tabular-nums; white-space:nowrap; }
.q-term{ color:var(--muted); white-space:nowrap; }
.q-total .q-total-label{
  text-align:right; padding:var(--total-pad,13px 10px); font-weight:var(--total-weight,600);
  text-transform:var(--total-transform,uppercase); letter-spacing:.06em; font-size:10.5px;
  border-top:var(--total-border,2px solid var(--ink)); border-bottom:var(--total-border-b,none);
  background:var(--total-fill,transparent); color:var(--total-color,var(--ink));
}
.q-total .q-total-val{
  text-align:right; padding:var(--total-pad,13px 10px); font-weight:var(--total-val-weight,700);
  font-size:var(--total-size,15px); font-variant-numeric:tabular-nums;
  border-top:var(--total-border,2px solid var(--ink)); border-bottom:var(--total-border-b,none);
  background:var(--total-fill,transparent); color:var(--total-color,var(--ink)); font-family:var(--fig-font,var(--body-font));
}
/* The rows above the grand total (recurring per year, one-time, ACV, or one per contract year) */
.q-subtotal .q-total-label{ text-align:right; padding:6px 10px; font-size:10.5px; letter-spacing:.04em; color:var(--muted); }
.q-subtotal .q-total-val{ text-align:right; padding:6px 10px; font-variant-numeric:tabular-nums; font-family:var(--fig-font,var(--body-font)); color:var(--ink); white-space:nowrap; }
/* sections */
.q-sections{ display:flex; flex-direction:column; gap:var(--section-gap); }
.q-section{ background:var(--sec-bg,transparent); border:var(--sec-border,0); border-radius:var(--sec-radius,0); padding:var(--sec-pad,0); }
.q-sheading{
  margin:0 0 var(--sh-mb,10px); font-family:var(--sh-font,var(--display-font));
  font-weight:var(--sh-weight,600); font-size:var(--sh-size,15px); line-height:1.2;
  letter-spacing:var(--sh-tracking,0); text-transform:var(--sh-transform,none);
  color:var(--sh-color,var(--ink)); border-bottom:var(--sh-rule,0); padding-bottom:var(--sh-rule-pad,0);
  border-left:var(--sh-tick,0); padding-left:var(--sh-tick-pad,0);
}
.q-sbody .q-p{ margin:0 0 9px; color:var(--body-color); }
.q-sbody .q-p:last-child{ margin-bottom:0; }
/* rich section bodies (real content: long-form agreement HTML) render on the same tokens */
.q-sbody{ color:var(--body-color); }
.q-sbody p{ margin:0 0 9px; }
.q-sbody p:last-child{ margin-bottom:0; }
.q-sbody ul, .q-sbody ol{ margin:0 0 9px; padding-left:20px; }
.q-sbody li{ margin:0 0 4px; }
.q-sbody strong{ font-weight:600; color:var(--ink); }
.q-sbody h1, .q-sbody h2, .q-sbody h3, .q-sbody h4{
  font-family:var(--sh-font,var(--display-font)); color:var(--sh-color,var(--ink));
  font-weight:var(--sh-weight,600); margin:14px 0 6px; line-height:1.25;
}
.q-sbody h1{ font-size:1.15em; } .q-sbody h2{ font-size:1.05em; } .q-sbody h3{ font-size:1em; }
.q-sbody table{ width:100%; border-collapse:collapse; margin:0 0 9px; font-size:.95em; }
.q-sbody th, .q-sbody td{ border:1px solid var(--hair); padding:5px 7px; text-align:left; vertical-align:top; }
/* author formatting — the exact classes the section editor emits and
   the sanitizer allows. Accent shades flow from the per-quote --accent, so a
   colored or highlighted run recolors with the quote. */
.q-align-left{ text-align:left; }
.q-align-center{ text-align:center; }
.q-align-right{ text-align:right; }
.q-size-small{ font-size:.85em; }
.q-size-large{ font-size:1.3em; line-height:1.35; }
.q-color-accent{ color:var(--accent-deep); }
.q-color-muted{ color:var(--muted); }
.q-highlight{ background:var(--accent-tint); padding:0 .18em; border-radius:2px; }
.q-highlight-yellow{ background:#fef3c7; padding:0 .18em; border-radius:2px; }
.q-font-sans{ font-family:'IBM Plex Sans', system-ui, sans-serif; }
.q-font-serif{ font-family:'Fraunces', Georgia, serif; }
.q-font-mono{ font-family:'JetBrains Mono', monospace; font-size:.92em; }
/* signature */
.q-sign{ margin-top:var(--section-gap); padding-top:20px; border-top:var(--sign-border,1px solid var(--hair)); }
.q-sign-title{
  font-family:var(--sh-font,var(--display-font)); font-weight:var(--sh-weight,600); font-size:13px;
  text-transform:var(--sh-transform,none); letter-spacing:var(--sh-tracking,0);
  margin-bottom:16px; color:var(--sh-color,var(--ink));
}
.q-sign-rows{ display:grid; grid-template-columns:repeat(3,1fr); gap:24px; }
.q-sign-line{ border-bottom:1.25px solid var(--hair-strong); height:34px; }
.q-sign-cap{ font-size:9px; text-transform:uppercase; letter-spacing:.08em; color:var(--muted); margin-top:6px; display:block; }
`;

/** The ten theme blocks (+ the three structural additions). */
export const LOOK_CSS = `
.look-ledger{
  --body-font:'IBM Plex Sans',system-ui,sans-serif; --display-font:'IBM Plex Sans',sans-serif; --fig-font:'JetBrains Mono',monospace;
  --title-size:27px; --title-weight:600; --title-tracking:-.015em;
  --brand-weight:700; --brand-tracking:.04em; --brand-border:1.5px solid var(--ink); --brand-radius:2px;
  --sh-transform:uppercase; --sh-tracking:.1em; --sh-size:11px; --sh-weight:700; --sh-color:var(--accent-deep);
  --sh-rule:1px solid var(--hair); --sh-rule-pad:7px;
  --th-fill:var(--accent-soft); --th-color:var(--accent-deep); --th-border:1.5px solid var(--accent-strong); --th-tracking:.09em;
  --total-fill:var(--accent-deep); --total-color:#fff; --total-border:0; --total-size:16px; --total-pad:14px 12px;
}
.look-masthead{
  --display-font:'Fraunces',Georgia,serif; --title-font:'Fraunces',Georgia,serif; --body-font:'IBM Plex Sans',sans-serif; --fig-font:'IBM Plex Sans',sans-serif;
  --brand-font:'Fraunces',serif; --brand-weight:600; --brand-size:17px; --brand-border:0; --brand-pad:0; --brand-tracking:0;
  --title-size:40px; --title-weight:600; --title-tracking:-.02em; --title-color:#fff; --title-bg:var(--accent-deep);
  --title-pad:20px 24px; --title-lh:1.05; --title-mt:20px;
  --sh-font:'Fraunces',serif; --sh-size:19px; --sh-weight:600; --sh-color:var(--ink); --sh-rule:1px solid var(--hair-strong); --sh-rule-pad:8px;
  --th-fill:transparent; --th-border:1.5px solid var(--ink); --th-color:var(--ink); --th-tracking:.1em;
  --total-border:2px solid var(--accent-deep); --total-fill:transparent; --total-color:var(--accent-deep); --total-size:19px;
}
.look-statute{
  --body-font:'Iowan Old Style','Palatino Linotype',Palatino,Georgia,serif; --display-font:'IBM Plex Sans',sans-serif; --title-font:'IBM Plex Sans',sans-serif; --fig-font:'IBM Plex Sans',sans-serif;
  --lh:1.5; --section-gap:20px; --body-color:#26282c;
  --title-size:22px; --title-weight:600; --title-tracking:.005em;
  --brand-weight:700; --brand-transform:uppercase; --brand-tracking:.16em; --brand-border:0; --brand-pad:0; --brand-size:13px; --brand-font:'IBM Plex Sans',sans-serif;
  --sh-font:'IBM Plex Sans',sans-serif; --sh-transform:uppercase; --sh-tracking:.14em; --sh-size:11px; --sh-weight:700; --sh-color:var(--ink);
  --sh-tick:2px solid var(--accent); --sh-tick-pad:11px;
  --th-fill:transparent; --th-border:1.25px solid var(--ink); --th-font:'IBM Plex Sans',sans-serif; --th-color:var(--ink);
  --row-border:1px solid var(--hair-strong);
  --total-border:1.25px solid var(--ink); --total-fill:transparent; --total-size:15px;
}
.look-signal{
  --body-font:'Space Grotesk',system-ui,sans-serif; --display-font:'Space Grotesk',sans-serif; --fig-font:'Space Grotesk',sans-serif;
  --title-size:34px; --title-weight:700; --title-tracking:-.03em; --title-lh:1.02;
  --brand-weight:700; --brand-bg:var(--ink); --brand-color:#fff; --brand-border:0; --brand-radius:6px; --brand-pad:8px 14px; --brand-tracking:-.01em;
  --sh-transform:none; --sh-weight:700; --sh-size:16px; --sh-tracking:-.01em; --sh-color:var(--ink); --sh-tick:3px solid var(--accent); --sh-tick-pad:13px;
  --th-fill:var(--ink); --th-color:#fff; --th-border:0; --th-transform:none; --th-tracking:0; --th-weight:600; --th-size:10px;
  --row-stripe:var(--accent-soft);
  --total-fill:var(--accent-deep); --total-color:#fff; --total-border:0; --total-size:19px; --total-transform:none; --total-pad:15px 12px;
}
.look-formal{
  --body-font:'IBM Plex Sans',system-ui,sans-serif; --display-font:'IBM Plex Sans',sans-serif; --fig-font:'IBM Plex Mono',monospace;
  --lh:1.62; --section-gap:30px; --body-color:#3a3d42;
  --title-size:26px; --title-weight:500; --title-tracking:0; --title-color:var(--accent-deep);
  --brand-weight:600; --brand-border:0; --brand-pad:0; --brand-tracking:.02em;
  --fields-border-top:2px solid var(--accent-tint); --fields-border-bottom:2px solid var(--accent-tint);
  --sh-transform:uppercase; --sh-tracking:.12em; --sh-size:11px; --sh-weight:600; --sh-color:var(--accent-deep);
  --th-fill:var(--accent-tint); --th-color:var(--accent-deep); --th-border:0; --th-weight:600;
  --row-border:1px solid var(--accent-soft);
  --total-fill:var(--accent-tint); --total-color:var(--accent-deep); --total-border:1px solid var(--accent); --total-size:16px;
}
.look-terminal{
  --body-font:'IBM Plex Sans',system-ui,sans-serif; --display-font:'JetBrains Mono',monospace; --title-font:'JetBrains Mono',monospace; --fig-font:'JetBrains Mono',monospace;
  --title-size:23px; --title-weight:700; --title-tracking:-.02em;
  --brand-font:'JetBrains Mono',monospace; --brand-weight:700; --brand-border:1.5px solid var(--ink); --brand-radius:0; --brand-pad:7px 12px; --brand-transform:uppercase; --brand-tracking:.02em; --brand-size:13px;
  --flabel-font:'JetBrains Mono',monospace; --flabel-tracking:.02em; --flabel-transform:none; --flabel-color:var(--accent-deep);
  --fields-border-top:1.5px dashed var(--hair-strong); --fields-border-bottom:1.5px dashed var(--hair-strong);
  --sh-font:'JetBrains Mono',monospace; --sh-transform:none; --sh-weight:700; --sh-size:13px; --sh-tracking:-.01em; --sh-color:var(--ink); --sh-tick:2px solid var(--accent); --sh-tick-pad:11px;
  --th-font:'JetBrains Mono',monospace; --th-fill:transparent; --th-border:1.5px dashed var(--hair-strong); --th-color:var(--muted); --th-transform:none; --th-tracking:0;
  --row-border:1px dashed var(--hair);
  --total-border:1.5px solid var(--ink); --total-fill:var(--accent-soft); --total-color:var(--ink); --total-size:16px;
}
.look-folio{
  --body-font:'Fraunces',Georgia,serif; --display-font:'Fraunces',serif; --title-font:'Fraunces',serif; --fig-font:'IBM Plex Sans',sans-serif;
  --lh:1.6; --section-gap:32px; --body-color:#2e2c2a;
  --title-size:38px; --title-weight:400; --title-tracking:-.01em; --title-lh:1.06;
  --brand-font:'IBM Plex Sans',sans-serif; --brand-weight:600; --brand-transform:uppercase; --brand-tracking:.22em; --brand-border:0; --brand-pad:0; --brand-color:var(--muted); --brand-size:11px;
  --flabel-tracking:.16em;
  --sh-font:'IBM Plex Sans',sans-serif; --sh-transform:uppercase; --sh-tracking:.18em; --sh-size:10.5px; --sh-weight:600; --sh-color:var(--accent-deep);
  --th-fill:transparent; --th-border:1px solid var(--ink); --th-color:var(--ink); --th-tracking:.14em;
  --row-border:1px solid var(--hair);
  --total-border:3px double var(--ink); --total-fill:transparent; --total-color:var(--accent-deep); --total-size:22px; --total-val-weight:500;
}
.look-column{
  --body-font:'IBM Plex Sans',sans-serif; --display-font:'Space Grotesk',sans-serif; --title-font:'Space Grotesk',sans-serif; --fig-font:'IBM Plex Mono',monospace;
  --title-size:28px; --title-weight:600; --title-tracking:-.02em;
  --brand-weight:700; --brand-border:0; --brand-pad:0; --brand-tracking:-.01em; --brand-font:'Space Grotesk',sans-serif;
  --sh-transform:uppercase; --sh-tracking:.12em; --sh-size:11px; --sh-weight:700; --sh-color:var(--accent-deep);
  --th-fill:var(--accent-deep); --th-color:#fff; --th-border:0; --th-weight:600; --th-transform:uppercase; --th-tracking:.06em;
  --row-stripe:var(--accent-soft);
  --total-fill:transparent; --total-border:2px solid var(--accent-deep); --total-color:var(--accent-deep); --total-size:16px;
  padding-left:98px;
}
.look-column::before{ content:""; position:absolute; left:0; top:0; bottom:0; width:8px; background:var(--accent); }
.look-column::after{  content:""; position:absolute; left:8px; top:0; bottom:0; width:1px; background:var(--hair); }
.look-brut{
  --body-font:'Space Grotesk',sans-serif; --display-font:'Space Grotesk',sans-serif; --fig-font:'JetBrains Mono',monospace;
  --title-size:46px; --title-weight:700; --title-tracking:-.04em; --title-transform:uppercase; --title-lh:.96; --title-mt:16px; --title-mb:0;
  --brand-weight:700; --brand-bg:var(--ink); --brand-color:#fff; --brand-border:0; --brand-radius:0; --brand-pad:9px 16px; --brand-transform:uppercase; --brand-tracking:.02em; --brand-size:14px;
  --fields-border-top:3px solid var(--ink); --fields-border-bottom:3px solid var(--ink);
  --sh-transform:uppercase; --sh-weight:700; --sh-size:15px; --sh-tracking:.02em; --sh-color:var(--ink); --sh-tick:6px solid var(--accent); --sh-tick-pad:14px;
  --th-fill:var(--ink); --th-color:#fff; --th-border:0; --th-transform:uppercase; --th-weight:700; --th-tracking:.04em; --th-size:10px;
  --row-border:1.5px solid var(--ink);
  --total-fill:var(--accent-deep); --total-color:#fff; --total-border:0; --total-size:24px; --total-transform:uppercase; --total-pad:18px 14px; --total-val-weight:700;
}
.look-brut .q-titlewrap{ border-bottom:5px solid var(--ink); padding-bottom:14px; margin-bottom:22px; }
.look-brut .q-desc{ font-size:11px; }
.look-gazette{
  --body-font:'Fraunces',Georgia,serif; --display-font:'Fraunces',serif; --title-font:'Fraunces',serif; --fig-font:'IBM Plex Sans',sans-serif;
  --lh:1.58; --section-gap:26px; --body-color:#26241f;
  --title-size:52px; --title-weight:600; --title-tracking:-.02em; --title-align:center; --title-lh:1.0; --title-mt:12px; --title-mb:0;
  --brand-font:'IBM Plex Sans',sans-serif; --brand-weight:600; --brand-transform:uppercase; --brand-tracking:.32em; --brand-border:0; --brand-pad:0; --brand-color:var(--ink); --brand-size:12px;
  --fields-align:center;
  --sh-font:'Fraunces',serif; --sh-transform:none; --sh-size:20px; --sh-weight:600; --sh-color:var(--ink);
  --th-fill:transparent; --th-border:2px solid var(--ink); --th-color:var(--ink); --th-tracking:.1em;
  --row-border:1px solid var(--hair-strong);
  --total-border:3px double var(--ink); --total-fill:transparent; --total-color:var(--ink); --total-size:20px; --total-val-weight:500;
}
.look-gazette .q-brand{ display:block; width:100%; text-align:center; }
.look-gazette .q-titlewrap{ border-top:4px double var(--ink); border-bottom:4px double var(--ink); padding:16px 0; margin-top:12px; }
.look-gazette .q-fields{ justify-items:center; }
.look-gazette .q-sheading{ text-align:center; border-bottom:1px solid var(--hair-strong); padding-bottom:8px; }
.look-gazette .q-section:first-child .q-sbody p:first-child::first-letter{
  font-family:'Fraunces',serif; font-size:3.4em; line-height:.78; float:left; font-weight:600;
  margin:6px 9px 0 0; color:var(--accent-deep);
}
`;

/** The full document stylesheet (fonts are added separately by the caller). */
export function looksStylesheet(): string {
  return `${BASE_CSS}\n${LOOK_CSS}`;
}
