/**
 * Retention for stored quote PDFs. A row past retain_until loses its bytes; the row (hash,
 * size, version) stays as evidence and the HubSpot copy is the permanent document. Floor: a
 * PDF is never purged while it is the current version (superseded_by_id IS NULL) or the only
 * copy of a version that never attached and has no newer attached version, so retryAttach and
 * downloads of the live document never hit pdf_purged. A cron route
 * wires this in; it takes no request and creates no route itself.
 */
import { client } from "@/lib/db";

export const DEFAULT_PDF_RETAIN_DAYS = 90;

export function pdfRetainDays(): number {
  const value = Number(process.env.QUOTING_PDF_RETAIN_DAYS);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : DEFAULT_PDF_RETAIN_DAYS;
}

export function retainUntil(from: Date): Date {
  return new Date(from.getTime() + pdfRetainDays() * 24 * 60 * 60 * 1000);
}

export async function retentionSweep(orgId?: string, now: Date = new Date()): Promise<{ purged: number }> {
  const rows = (await client.unsafe(
    `UPDATE quoting_pdf_documents d
        SET bytes = NULL, purged_at = $1
      WHERE d.bytes IS NOT NULL
        AND d.retain_until IS NOT NULL
        AND d.retain_until < $1
        ${orgId ? "AND d.org_id = $2" : ""}
        AND NOT EXISTS (
          SELECT 1 FROM quoting_export_versions v
           WHERE v.org_id = d.org_id
             AND v.pdf_id = d.id
             AND (
               v.superseded_by_id IS NULL
               OR (
                 v.hubspot_file_id IS NULL
                 AND NOT EXISTS (
                   SELECT 1 FROM quoting_export_versions n
                    WHERE n.org_id = v.org_id
                      AND n.quote_id = v.quote_id
                      AND n.version > v.version
                      AND n.hubspot_file_id IS NOT NULL
                 )
               )
             )
        )
      RETURNING d.id`,
    orgId ? [now.toISOString(), orgId] : [now.toISOString()]
  )) as unknown as Array<{ id: string }>;
  return { purged: rows.length };
}
