'use client';

/**
 * Configured quote document — the header fields and products table exactly as the
 * template's headerConfig / columnConfig describe them, in the shared `.q-*`
 * markup of the look system. Both the builder canvas and the PDF render
 * from this structure + lib/quoting/quote-looks.ts, so the two can never drift. The
 * <style> injected here carries the bundled fonts and the base + look CSS for
 * every canvas surface that renders a quote (builder, preview, approval review).
 */

import React from 'react';
import type { ColumnConfig, HeaderConfig } from '@/lib/quoting/templates';
import type {
  QuotingLineItem,
  QuotingTemplateColumnConfig,
  QuotingTemplateHeaderField,
} from '@/lib/quoting/types';
import {
  buildRenderedHeader,
  buildRenderedTable,
  totalRowLayout,
  type HeaderContext,
} from '@/lib/quoting/render-doc';
import { canvasFontFaceCss } from '@/lib/quoting/document-css';
import { looksStylesheet } from '@/lib/quoting/quote-looks';

interface QuoteDocumentProps {
  columnConfig: QuotingTemplateColumnConfig;
  headerConfig: QuotingTemplateHeaderField[];
  lineItems: QuotingLineItem[];
  header: HeaderContext;
}

/** Injected once per rendered document; the CSS is global but scoped to `.quote`. */
export function QuoteDocumentStyles() {
  return <style dangerouslySetInnerHTML={{ __html: `${canvasFontFaceCss()}\n${looksStylesheet()}` }} />;
}

export function QuoteDocument({ columnConfig, headerConfig, lineItems, header }: QuoteDocumentProps) {
  // Config is validated server-side (lib/quoting/templates.ts); the client mirror
  // types widen the key to string, so narrow back for the shared renderer.
  const table = buildRenderedTable(lineItems, columnConfig as unknown as ColumnConfig, header.currency);
  const headerFields = buildRenderedHeader(headerConfig as unknown as HeaderConfig, { ...header, lineItems: header.lineItems ?? lineItems });
  // The value goes under the money column, wherever the template put it —
  // shared with the PDF so the two cannot drift.
  const { labelSpan, trailingSpan } = totalRowLayout(table.columns);

  return (
    <>
      <QuoteDocumentStyles />
      {headerFields.length > 0 && (
        <div className="q-fields" data-testid="quote-document-header">
          {headerFields.map((field) => (
            <div key={field.key} className="q-field">
              <span className="q-flabel">{field.label}</span>
              <span className="q-fval">{field.value}</span>
            </div>
          ))}
        </div>
      )}

      <table className="q-table" data-testid="quote-document-table">
        <thead>
          <tr>
            {table.columns.map((column) => (
              <th key={column.key} scope="col" className={`q-th${column.numeric ? ' q-th-num' : ''}`}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, index) => (
            <tr key={`${row.cells[0]?.value ?? 'row'}-${index}`} className="q-row">
              {row.cells.map((cell, i) => {
                if (i === 0) {
                  return (
                    <td key={cell.key} className="q-cell">
                      <span className="q-item">{cell.value}</span>
                      {row.note && <span className="q-note" style={{ display: 'block', fontSize: '0.8em', fontStyle: 'italic', opacity: 0.8, marginTop: 2 }}>{row.note}</span>}
                    </td>
                  );
                }
                const isTerm = table.columns[i]?.key === 'recurringBillingPeriod' || table.columns[i]?.key === 'term';
                return (
                  <td key={cell.key} className={`q-cell${cell.numeric ? ' q-num' : isTerm ? ' q-term' : ''}`}>
                    {cell.value}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
        {table.showTotalRow && table.columns.length > 0 && (
          <tfoot>
            {/* Sub-rows (recurring, one-time, ACV, or one per contract year), then the TCV. */}
            {table.totalRows.map((row) => (
              <tr
                key={row.key}
                className={row.grand ? 'q-total' : 'q-subtotal'}
                data-testid={row.grand ? 'quote-document-total' : `quote-document-total-${row.key}`}
              >
                {labelSpan > 0 && (
                  <td className="q-total-label" colSpan={labelSpan}>
                    {row.label}
                  </td>
                )}
                <td className="q-total-val q-num">{row.value}</td>
                {trailingSpan > 0 &&
                  (labelSpan > 0 ? (
                    <td colSpan={trailingSpan} />
                  ) : (
                    <td className="q-total-label" colSpan={trailingSpan}>
                      {row.label}
                    </td>
                  ))}
              </tr>
            ))}
          </tfoot>
        )}
      </table>
    </>
  );
}
