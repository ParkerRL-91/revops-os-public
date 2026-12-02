/**
 * Quote style pipeline (look system). Normalization is backward
 * compatible (legacy/unknown presets → the default look), a custom accent wins
 * over the swatch, styleCssVars derives the four accent shades on the root, and
 * every look emits its `look-<key>` marker plus the bundled fonts and `.q-*`
 * markup in the exported PDF HTML.
 */
import { describe, it, expect } from 'vitest';
import {
  STYLE_PRESETS,
  accentNeedsDarkening,
  contrastWithWhite,
  defaultStyle,
  effectiveAccent,
  normalizeStyle,
  presetClass,
  styleCssVars,
  type QuotingStyleValues,
} from './style';
import { LOOK_KEYS } from './quote-looks';
import { buildQuoteDocumentHtml } from './pdf/document';
import { defaultColumnConfig, defaultHeaderConfig } from './templates';

describe('normalizeStyle', () => {
  it('normalizes a legacy style (unknown preset) to the default look', () => {
    const legacy = { preset: 'meridian', accent: '#0f766e', font: 'serif', showLogo: false, compact: true };
    const normalized = normalizeStyle(legacy);
    expect(normalized.preset).toBe(defaultStyle().preset);
    expect(normalized.accent).toBe('#0f766e');
  });

  it('falls back to the default for null and an unknown preset', () => {
    expect(normalizeStyle(null)).toEqual(defaultStyle());
    expect(normalizeStyle({ preset: 'bogus' }).preset).toBe(defaultStyle().preset);
  });

  it('accepts every packaged look and keeps a valid custom accent (lowercased)', () => {
    for (const preset of LOOK_KEYS) expect(normalizeStyle({ preset }).preset).toBe(preset);
    expect(normalizeStyle({ customAccent: '#1A2B3C' }).customAccent).toBe('#1a2b3c');
    expect(normalizeStyle({ customAccent: 'red' }).customAccent).toBeUndefined();
  });
});

describe('styleCssVars (accent-shade derivation)', () => {
  it('emits the accent plus four derived shades', () => {
    const vars = styleCssVars({ ...defaultStyle(), accent: '#2563eb' });
    expect(vars['--accent']).toBe('#2563eb');
    for (const key of ['--accent-strong', '--accent-deep', '--accent-tint', '--accent-soft']) {
      expect(vars[key]).toMatch(/^#[0-9a-f]{6}$/);
    }
    // strong/deep are darker than the accent; tint/soft lighter.
    expect(contrastWithWhite(vars['--accent-deep'])).toBeGreaterThan(contrastWithWhite('#2563eb'));
    expect(contrastWithWhite(vars['--accent-soft'])).toBeLessThan(contrastWithWhite('#2563eb'));
  });

  it('lets a custom accent win and derives its shades', () => {
    const style: QuotingStyleValues = { ...defaultStyle(), accent: '#2563eb', customAccent: '#884400' };
    expect(effectiveAccent(style)).toBe('#884400');
    expect(styleCssVars(style)['--accent']).toBe('#884400');
  });

  it('keeps reversed-on-accent text legible via --accent-deep, even for a light accent', () => {
    // --accent-deep is the fixed darken looks use for white-on-accent fills.
    const deep = styleCssVars({ ...defaultStyle(), customAccent: '#f59e0b' })['--accent-deep'];
    expect(contrastWithWhite(deep)).toBeGreaterThanOrEqual(4.5);
    expect(accentNeedsDarkening('#f59e0b')).toBe(true);
  });
});

describe('presetClass', () => {
  it('selects the base document and a look', () => {
    expect(presetClass({ ...defaultStyle(), preset: 'masthead' })).toBe('quote look-masthead');
  });
});

describe('exported PDF HTML', () => {
  const baseInput = {
    title: 'Acme quote',
    columnConfig: defaultColumnConfig(),
    headerConfig: defaultHeaderConfig(),
    lineItems: [{ sku: 'A', name: 'Item', productId: '1', amount: 100, quantity: 1, recurringBillingPeriod: 'P12M' }],
    header: {
      deal: { dealname: 'Acme' },
      company: { name: 'Acme' },
      currency: 'USD',
      validUntil: '2027-01-01',
      quoteDate: '2026-07-13',
    },
    sections: [{ name: 'Terms', html: '<p>Body.</p>' }],
  };

  it('emits each look marker, the base .q-* markup, and the accent vars', () => {
    for (const preset of STYLE_PRESETS) {
      const html = buildQuoteDocumentHtml({ ...baseInput, style: { ...defaultStyle(), preset } });
      expect(html).toContain(`look-${preset}`);
    }
    const html = buildQuoteDocumentHtml({ ...baseInput, style: defaultStyle() });
    expect(html).toContain('class="q-table"');
    expect(html).toContain('class="q-fields"');
    expect(html).toContain('class="q-sheading"');
    expect(html).toContain('--accent:');
    expect(html).toContain('--accent-deep:');
  });

  it('embeds the bundled fonts and the base + look stylesheet', () => {
    const html = buildQuoteDocumentHtml({ ...baseInput, style: { ...defaultStyle(), preset: 'signal' } });
    expect(html).toContain('@font-face');
    expect(html).toContain('font-family:"Space Grotesk"');
    expect(html).toContain('font-family:"IBM Plex Sans"');
    expect(html).toContain('data:font/woff2;base64,');
    expect(html).toContain('.look-signal');
  });
});
