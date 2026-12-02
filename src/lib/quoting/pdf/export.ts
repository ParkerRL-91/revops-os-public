/**
 * Quote PDF export.
 *
 * Order matters: the approval gate (assertExportAllowed) runs on the content hash first, the
 * deal is re-read live from HubSpot (never the synced copy), a version number is allocated so
 * it can be stamped in the footer, then render, store the bytes in Postgres, and attach to the
 * deal. A render or store failure rolls the version back and never reports success. An attach
 * failure keeps the PDF (the rep can still download it) and returns a typed error that
 * retryAttach can finish without rendering again. Every query is scoped to the org.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { quotingExportVersions, quotingPdfDocuments, quotingQuoteBuilds, quotingQuotes } from "@/lib/db/quoting-schema";
import { logAuditEvent } from "@/lib/audit";
import { HubSpotAuthError, type HubSpotClient } from "@/lib/hubspot/client";
import { HUBSPOT_AUTH_EXPIRED_MESSAGE, hubspotErrorLogDetail } from "@/lib/hubspot/failure-copy";
import { HubSpotReconnectRequiredError, mapHubSpotError } from "@/lib/hubspot/quoting-scopes";
import { assertExportAllowed, type ExportBlockedReason } from "../approval-shared";
import { getBrandingDataUri } from "../branding";
import { dealLockKey } from "../deal-lock";
import { STUCK_THRESHOLD_MINUTES, markBuildFailed } from "../claims";
import { customLineItemProperties, fetchLiveDealContext, type DealContextReader } from "../context";
import { loadRuleReferencedProperties, pricedDealContext } from "../pricing";
import { defaultStyle, type QuotingStyleValues } from "../style";
import type { ColumnConfig, HeaderConfig } from "../templates";
import { AttachError, PDF_FOLDER, attachFailure, attachWithRetry, pdfFileName, quoteNoteBody, type RetryOptions } from "./attach";
import { buildQuoteDocumentHtml } from "./document";
import { assertPdfBytes, getPdfRenderer, type PdfRenderer } from "./renderer";
import { retainUntil } from "./retention";

export interface ExportHubspot extends DealContextReader {
  uploadFile(bytes: Buffer, fileName: string, folderPath: string, contentType?: string): Promise<{ id: string; url: string }>;
  createDealNote(dealId: string, body: string, attachmentIds?: string[]): Promise<{ id: string }>;
}

export interface ExportContent {
  title: string;
  /** YYYY-MM-DD */
  validUntil: string;
  /** YYYY-MM-DD */
  quoteDate: string;
  /** Hash of the content being exported; compared to the approved hash by the gate. */
  contentHash: string;
  approvalRequired: boolean;
  columnConfig: ColumnConfig;
  headerConfig: HeaderConfig;
  sections: Array<{ name: string; html: string }>;
  style?: QuotingStyleValues;
  repName?: string;
}

export interface ExportDeps extends RetryOptions {
  hubspot: ExportHubspot;
  renderer?: PdfRenderer;
  now?: () => Date;
}

export interface AttachFailure {
  code: AttachError["code"] | "pdf_purged";
  message: string;
  attempts: number;
}

export type ExportFailureReason =
  | "not_found"
  | ExportBlockedReason
  | "export_superseded"
  | "export_in_progress"
  | "deal_context_unavailable"
  | "render_failed"
  | "store_failed";

export type ExportResult =
  | {
      ok: true;
      pdfReady: true;
      attached: boolean;
      version: number;
      versionId: string;
      pdfId: string;
      hubspotFileId: string | null;
      dealNoteId?: string;
      attachError?: AttachFailure;
    }
  | { ok: false; reason: ExportFailureReason; message: string };

type VersionRow = typeof quotingExportVersions.$inferSelect;
type BuildRow = typeof quotingQuoteBuilds.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
  return code === "23505";
}

// Failure copy is fixed: it is persisted on the build and returned to the browser, so the raw
// error (which can carry HubSpot's response body) goes to the server log only.
const DEAL_READ_FAILED = "The deal could not be read from HubSpot. Check the HubSpot connection and try again.";
const RENDER_FAILED = "The quote PDF could not be rendered. Try the export again, and ask an admin to check the PDF renderer if it keeps failing.";
const STORE_FAILED = "The quote PDF could not be saved. Try the export again.";

function dealReadFailure(err: unknown): string {
  console.error("[quoting] export deal read failed", hubspotErrorLogDetail(err));
  const mapped = mapHubSpotError(err);
  if (mapped instanceof HubSpotAuthError) return HUBSPOT_AUTH_EXPIRED_MESSAGE;
  if (mapped instanceof HubSpotReconnectRequiredError) return mapped.message;
  return DEAL_READ_FAILED;
}

export function hubspotExportClient(client: HubSpotClient): ExportHubspot {
  return {
    async getDeal(dealId, properties, associations) {
      const deal = await client.getObject("deals", dealId, properties);
      const lists = await Promise.all(associations.map(async (to) => [to, await client.getAssociations("deals", dealId, to)] as const));
      return {
        properties: deal.properties,
        associations: Object.fromEntries(lists.map(([to, res]) => [to, { results: res.results.map((r) => ({ id: String(r.toObjectId) })) }])),
      };
    },
    getCompany: (companyId, properties) => client.getObject("companies", companyId, properties),
    // batch/read reflects writes at once; CRM search lags behind just-created line items and
    // silently dropped them.
    async batchReadLineItems(ids, properties) {
      if (ids.length === 0) return [];
      const rows = await client.batchReadObjects("line_items", ids, properties);
      const found = new Map(rows.map((r) => [r.id, { id: r.id, properties: r.properties }]));
      return ids.flatMap((id) => (found.has(id) ? [found.get(id)!] : []));
    },
    uploadFile: (bytes, fileName, folderPath, contentType) => client.uploadFile(bytes, fileName, folderPath, contentType),
    createDealNote: (dealId, body, attachmentIds) => client.createDealNote(dealId, body, attachmentIds),
  };
}

async function loadBuild(orgId: string, buildId: string, executor: typeof db | Tx = db) {
  const [row] = await executor
    .select()
    .from(quotingQuoteBuilds)
    .where(and(eq(quotingQuoteBuilds.orgId, orgId), eq(quotingQuoteBuilds.id, buildId)));
  return row ?? null;
}

async function loadQuote(orgId: string, quoteId: string) {
  const [row] = await db
    .select({ id: quotingQuotes.id, dealId: quotingQuotes.dealId })
    .from(quotingQuotes)
    .where(and(eq(quotingQuotes.orgId, orgId), eq(quotingQuotes.id, quoteId)));
  return row ?? null;
}

async function latestVersionForBuild(orgId: string, buildId: string): Promise<VersionRow | null> {
  const [row] = await db
    .select()
    .from(quotingExportVersions)
    .where(and(eq(quotingExportVersions.orgId, orgId), eq(quotingExportVersions.buildId, buildId)))
    .orderBy(desc(quotingExportVersions.version))
    .limit(1);
  return row ?? null;
}

/** The answer for a build that already finished exporting, or null when it has not. */
function exportedOutcome(build: BuildRow, latest: VersionRow | null, contentHash: string): ExportResult | null {
  if (build.approvalState !== "EXPORTED" || !latest?.pdfDocumentId) return null;
  if (build.exportedContentHash === contentHash) return resultFromVersion(latest, build.attachError);
  return {
    ok: false,
    reason: "export_superseded",
    message: "This quote was already exported and its content has changed since. Start a new version to export again.",
  };
}

/**
 * Re-checks idempotency and allocates the version under a per-build transaction lock, so two
 * exports of one build that both passed the early EXPORTED check cannot both allocate.
 * A version row for a build that is not yet EXPORTED belongs to an export still in flight, unless
 * it is older than the claim stuck threshold (a crashed export), which must not block forever.
 */
async function claimVersion(params: {
  orgId: string;
  quoteId: string;
  dealId: string;
  buildId: string;
  userId: string;
  approvalRef: string | null;
  exportedAt: Date;
  contentHash: string;
}): Promise<{ version: VersionRow } | { result: ExportResult }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        // Lock order is always deal, then build: deleteQuote takes only the deal lock.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${dealLockKey(params.orgId, params.dealId)}))`);
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`quoting-export-build:${params.orgId}:${params.buildId}`}))`);
        const build = await loadBuild(params.orgId, params.buildId, tx);
        if (!build) return { result: { ok: false, reason: "not_found", message: "Quote not found." } as const };
        const [latest] = await tx
          .select({ row: quotingExportVersions, recent: sql<boolean>`${quotingExportVersions.createdAt} > now() - make_interval(mins => ${STUCK_THRESHOLD_MINUTES})` })
          .from(quotingExportVersions)
          .where(and(eq(quotingExportVersions.orgId, params.orgId), eq(quotingExportVersions.buildId, params.buildId)))
          .orderBy(desc(quotingExportVersions.version))
          .limit(1);
        const done = exportedOutcome(build, latest?.row ?? null, params.contentHash);
        if (done) return { result: done };
        if (latest?.recent) {
          return {
            result: { ok: false, reason: "export_in_progress", message: "This quote is already being exported. Try again in a moment." } as const,
          };
        }
        const [max] = await tx
          .select({ value: sql<number | null>`max(${quotingExportVersions.version})` })
          .from(quotingExportVersions)
          .where(and(eq(quotingExportVersions.orgId, params.orgId), eq(quotingExportVersions.quoteId, params.quoteId)));
        const [row] = await tx
          .insert(quotingExportVersions)
          .values({
            orgId: params.orgId,
            dealId: params.dealId,
            quoteId: params.quoteId,
            lineageKey: params.quoteId,
            version: (max?.value ?? 0) + 1,
            buildId: params.buildId,
            approvalRef: params.approvalRef,
            exportedAt: params.exportedAt,
            exportedByUserId: params.userId,
          })
          .returning();
        return { version: row };
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw new Error("Could not allocate an export version after 5 attempts.");
}

async function discardVersion(orgId: string, versionId: string): Promise<void> {
  await db
    .delete(quotingExportVersions)
    .where(and(eq(quotingExportVersions.orgId, orgId), eq(quotingExportVersions.id, versionId)));
}

async function failExport(orgId: string, buildId: string, reason: ExportFailureReason, message: string): Promise<ExportResult> {
  await markBuildFailed(orgId, buildId, message);
  return { ok: false, reason, message };
}

interface AttachOutcome {
  fileId: string | null;
  fileUrl: string | null;
  noteId?: string;
  error?: AttachFailure;
}

async function persistUpload(orgId: string, buildId: string, versionId: string, fileId: string, fileUrl: string): Promise<void> {
  await db
    .update(quotingExportVersions)
    .set({ hubspotFileId: fileId, hubspotFileUrl: fileUrl || null, updatedAt: new Date() })
    .where(and(eq(quotingExportVersions.orgId, orgId), eq(quotingExportVersions.id, versionId)));
  await db
    .update(quotingQuoteBuilds)
    .set({ hubspotFileId: fileId, hubspotFileUrl: fileUrl || null, updatedAt: new Date() })
    .where(and(eq(quotingQuoteBuilds.orgId, orgId), eq(quotingQuoteBuilds.id, buildId)));
}

/** Upload (unless the file already exists) then note, each with retry. The file id is saved the moment the upload lands. */
async function attachToDeal(
  ctx: {
    orgId: string;
    buildId: string;
    versionId: string;
    dealId: string;
    title: string;
    version: number;
    existingFileId: string | null;
    existingFileUrl: string | null;
    loadBytes: () => Promise<Buffer | null>;
  },
  deps: Pick<ExportDeps, "hubspot" | "sleep" | "maxAttempts" | "baseDelayMs">
): Promise<AttachOutcome> {
  let fileId = ctx.existingFileId;
  let fileUrl = ctx.existingFileUrl;
  try {
    if (!fileId) {
      const bytes = await ctx.loadBytes();
      if (!bytes) {
        return { fileId: null, fileUrl: null, error: { code: "pdf_purged", message: "The stored PDF was removed by retention and was never uploaded.", attempts: 0 } };
      }
      const uploaded = await attachWithRetry(() => deps.hubspot.uploadFile(bytes, pdfFileName(ctx.title, ctx.version), PDF_FOLDER), deps);
      fileId = uploaded.id;
      fileUrl = uploaded.url;
      await persistUpload(ctx.orgId, ctx.buildId, ctx.versionId, fileId, fileUrl);
    }
    const note = await attachWithRetry(() => deps.hubspot.createDealNote(ctx.dealId, quoteNoteBody(ctx.title, ctx.version), [fileId!]), deps);
    return { fileId, fileUrl, noteId: note.id };
  } catch (err) {
    return { fileId, fileUrl, error: attachFailure(err) };
  }
}

/** Runs only after a successful attach, so a failed attach leaves the previous attached version current. */
async function supersedeOlderVersions(orgId: string, quoteId: string, versionId: string, version: number): Promise<void> {
  await db
    .update(quotingExportVersions)
    .set({ supersededById: versionId, updatedAt: new Date() })
    .where(
      and(
        eq(quotingExportVersions.orgId, orgId),
        eq(quotingExportVersions.quoteId, quoteId),
        lt(quotingExportVersions.version, version),
        isNull(quotingExportVersions.supersededById)
      )
    );
}

async function recordAttachResult(orgId: string, buildId: string, outcome: AttachOutcome): Promise<void> {
  await db
    .update(quotingQuoteBuilds)
    .set({
      hubspotFileId: outcome.fileId,
      hubspotFileUrl: outcome.fileUrl,
      attachError: outcome.error ? outcome.error.message : null,
      updatedAt: new Date(),
    })
    .where(and(eq(quotingQuoteBuilds.orgId, orgId), eq(quotingQuoteBuilds.id, buildId)));
}

async function loadPdfBytes(orgId: string, pdfId: string | null): Promise<Buffer | null> {
  if (!pdfId) return null;
  const [row] = await db
    .select({ bytes: quotingPdfDocuments.bytes })
    .from(quotingPdfDocuments)
    .where(and(eq(quotingPdfDocuments.orgId, orgId), eq(quotingPdfDocuments.id, pdfId)));
  return row?.bytes ? Buffer.from(row.bytes) : null;
}

function resultFromVersion(version: VersionRow, attachError: string | null): ExportResult {
  return {
    ok: true,
    pdfReady: true,
    attached: version.hubspotFileId != null && attachError == null,
    version: version.version,
    versionId: version.id,
    pdfId: version.pdfDocumentId ?? "",
    hubspotFileId: version.hubspotFileId,
    ...(attachError ? { attachError: { code: "attach_failed" as const, message: attachError, attempts: 0 } } : {}),
  };
}

export async function exportQuote(
  args: { orgId: string; userId: string; quoteId: string; buildId: string; content: ExportContent },
  deps: ExportDeps
): Promise<ExportResult> {
  const { orgId, userId, quoteId, buildId, content } = args;
  const now = deps.now?.() ?? new Date();

  const [build, quote] = await Promise.all([loadBuild(orgId, buildId), loadQuote(orgId, quoteId)]);
  if (!build || !quote || build.dealId !== quote.dealId || (build.quoteId && build.quoteId !== quoteId)) {
    return { ok: false, reason: "not_found", message: "Quote not found." };
  }

  if (build.approvalState === "EXPORTED") {
    const done = exportedOutcome(build, await latestVersionForBuild(orgId, buildId), content.contentHash);
    if (done) return done;
  }

  const gate = assertExportAllowed(
    { contentHash: content.contentHash, approvalRequired: content.approvalRequired },
    { approvalState: build.approvalState, approvedContentHash: build.approvedContentHash }
  );
  if (!gate.allowed) return { ok: false, reason: gate.reason, message: gate.message };

  let dealContext;
  try {
    const ruleProperties = await loadRuleReferencedProperties(orgId);
    const live = await fetchLiveDealContext(deps.hubspot, build.dealId, customLineItemProperties(content.columnConfig), ruleProperties);
    dealContext = await pricedDealContext(orgId, build.dealId, live);
  } catch (err) {
    return failExport(orgId, buildId, "deal_context_unavailable", dealReadFailure(err));
  }

  const claim = await claimVersion({
    orgId,
    quoteId,
    dealId: build.dealId,
    buildId,
    userId,
    approvalRef: content.approvalRequired ? build.approvedContentHash : null,
    exportedAt: now,
    contentHash: content.contentHash,
  });
  if ("result" in claim) return claim.result;
  const { version } = claim;

  let bytes: Buffer;
  try {
    const html = buildQuoteDocumentHtml({
      title: content.title,
      columnConfig: content.columnConfig,
      headerConfig: content.headerConfig,
      lineItems: dealContext.lineItems,
      header: {
        deal: dealContext.deal,
        company: dealContext.company,
        currency: dealContext.deal.deal_currency_code || "USD",
        validUntil: content.validUntil,
        quoteDate: content.quoteDate,
        repName: content.repName,
      },
      sections: content.sections,
      style: content.style ?? defaultStyle(),
      logoDataUri: await getBrandingDataUri(orgId),
    });
    bytes = assertPdfBytes(
      await (deps.renderer ?? getPdfRenderer()).render(html, {
        footerTitle: content.title,
        footerVersion: version.version,
        footerDate: content.quoteDate,
      })
    );
  } catch (err) {
    console.error("[quoting] PDF render failed", hubspotErrorLogDetail(err));
    await discardVersion(orgId, version.id);
    return failExport(orgId, buildId, "render_failed", RENDER_FAILED);
  }

  let pdfId: string;
  try {
    pdfId = await db.transaction(async (tx) => {
      const [pdf] = await tx
        .insert(quotingPdfDocuments)
        .values({
          orgId,
          buildId,
          quoteId,
          version: version.version,
          bytes,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          sizeBytes: bytes.length,
          retainUntil: retainUntil(now),
        })
        .returning({ id: quotingPdfDocuments.id });
      await tx
        .update(quotingExportVersions)
        .set({ pdfDocumentId: pdf.id, updatedAt: new Date() })
        .where(and(eq(quotingExportVersions.orgId, orgId), eq(quotingExportVersions.id, version.id)));
      return pdf.id;
    });
  } catch (err) {
    console.error("[quoting] PDF store failed", hubspotErrorLogDetail(err));
    await discardVersion(orgId, version.id);
    return failExport(orgId, buildId, "store_failed", STORE_FAILED);
  }

  const outcome = await attachToDeal(
    {
      orgId,
      buildId,
      versionId: version.id,
      dealId: build.dealId,
      title: content.title,
      version: version.version,
      existingFileId: null,
      existingFileUrl: null,
      loadBytes: async () => bytes,
    },
    deps
  );
  if (!outcome.error) await supersedeOlderVersions(orgId, quoteId, version.id, version.version);

  await db
    .update(quotingQuoteBuilds)
    .set({
      status: "CREATED",
      approvalState: "EXPORTED",
      exportedContentHash: content.contentHash,
      title: content.title,
      validUntil: content.validUntil,
      exportedAt: now,
      exportedByUserId: userId,
      hubspotFileId: outcome.fileId,
      hubspotFileUrl: outcome.fileUrl,
      attachError: outcome.error ? outcome.error.message : null,
      updatedAt: new Date(),
    })
    .where(and(eq(quotingQuoteBuilds.orgId, orgId), eq(quotingQuoteBuilds.id, buildId)));

  await logAuditEvent({
    orgId,
    userId,
    action: "quoting.export",
    entityType: "quoting_quote",
    entityId: quoteId,
    changes: { version: { after: version.version }, attached: { after: !outcome.error } },
  });

  return {
    ok: true,
    pdfReady: true,
    attached: !outcome.error,
    version: version.version,
    versionId: version.id,
    pdfId,
    hubspotFileId: outcome.fileId,
    ...(outcome.noteId ? { dealNoteId: outcome.noteId } : {}),
    ...(outcome.error ? { attachError: outcome.error } : {}),
  };
}

export type RetryAttachResult =
  | { ok: true; attached: true; dealNoteId?: string }
  | { ok: true; attached: false; attachError: AttachFailure }
  | { ok: false; reason: "not_found"; message: string };

export async function retryAttach(
  args: { orgId: string; buildId: string },
  deps: Pick<ExportDeps, "sleep" | "maxAttempts" | "baseDelayMs"> & { hubspot: Pick<ExportHubspot, "uploadFile" | "createDealNote"> }
): Promise<RetryAttachResult> {
  const { orgId, buildId } = args;
  const build = await loadBuild(orgId, buildId);
  const version = build ? await latestVersionForBuild(orgId, buildId) : null;
  if (!build || !version?.pdfDocumentId) return { ok: false, reason: "not_found", message: "Export not found." };
  if (build.hubspotFileId && !build.attachError) return { ok: true, attached: true };

  const outcome = await attachToDeal(
    {
      orgId,
      buildId,
      versionId: version.id,
      dealId: build.dealId,
      title: build.title ?? "quote",
      version: version.version,
      existingFileId: build.hubspotFileId ?? version.hubspotFileId,
      existingFileUrl: build.hubspotFileUrl ?? version.hubspotFileUrl,
      loadBytes: () => loadPdfBytes(orgId, version.pdfDocumentId),
    },
    { ...deps, hubspot: deps.hubspot as ExportHubspot }
  );
  await recordAttachResult(orgId, buildId, outcome);
  if (!outcome.error && version.quoteId) await supersedeOlderVersions(orgId, version.quoteId, version.id, version.version);
  return outcome.error ? { ok: true, attached: false, attachError: outcome.error } : { ok: true, attached: true, dealNoteId: outcome.noteId };
}

export interface ExportVersionView {
  id: string;
  version: number;
  quoteId: string | null;
  dealId: string;
  exportedAt: Date;
  exportedByUserId: string | null;
  exportedByName: string | null;
  current: boolean;
  superseded: boolean;
  approvalRef: string | null;
  hubspotFileId: string | null;
  hubspotFileUrl: string | null;
  /** False once retention removed the stored bytes; the HubSpot copy remains. */
  pdfAvailable: boolean;
}

export async function listExportVersions(orgId: string, filter: { dealId?: string; quoteId?: string } = {}): Promise<ExportVersionView[]> {
  const rows = await db
    .select({
      id: quotingExportVersions.id,
      version: quotingExportVersions.version,
      quoteId: quotingExportVersions.quoteId,
      dealId: quotingExportVersions.dealId,
      exportedAt: quotingExportVersions.exportedAt,
      exportedByUserId: quotingExportVersions.exportedByUserId,
      exportedByName: users.name,
      supersededById: quotingExportVersions.supersededById,
      approvalRef: quotingExportVersions.approvalRef,
      hubspotFileId: quotingExportVersions.hubspotFileId,
      hubspotFileUrl: quotingExportVersions.hubspotFileUrl,
      hasBytes: sql<boolean>`${quotingPdfDocuments.bytes} is not null`,
    })
    .from(quotingExportVersions)
    .leftJoin(quotingPdfDocuments, and(eq(quotingExportVersions.pdfDocumentId, quotingPdfDocuments.id), eq(quotingPdfDocuments.orgId, orgId)))
    .leftJoin(users, and(eq(quotingExportVersions.exportedByUserId, users.id), eq(users.orgId, orgId)))
    .where(
      and(
        eq(quotingExportVersions.orgId, orgId),
        filter.quoteId ? eq(quotingExportVersions.quoteId, filter.quoteId) : undefined,
        filter.dealId ? eq(quotingExportVersions.dealId, filter.dealId) : undefined
      )
    )
    .orderBy(desc(quotingExportVersions.version));
  return rows.map(({ supersededById, hasBytes, ...row }) => ({
    ...row,
    current: supersededById == null,
    superseded: supersededById != null,
    pdfAvailable: hasBytes === true,
  }));
}

export async function getExportPdf(
  orgId: string,
  versionId: string
): Promise<{ bytes: Buffer; fileName: string; sha256: string } | { purged: true } | null> {
  const [row] = await db
    .select({
      bytes: quotingPdfDocuments.bytes,
      sha256: quotingPdfDocuments.sha256,
      version: quotingExportVersions.version,
      title: quotingQuoteBuilds.title,
    })
    .from(quotingExportVersions)
    .innerJoin(quotingPdfDocuments, and(eq(quotingExportVersions.pdfDocumentId, quotingPdfDocuments.id), eq(quotingPdfDocuments.orgId, orgId)))
    .leftJoin(quotingQuoteBuilds, and(eq(quotingExportVersions.buildId, quotingQuoteBuilds.id), eq(quotingQuoteBuilds.orgId, orgId)))
    .where(and(eq(quotingExportVersions.orgId, orgId), eq(quotingExportVersions.id, versionId)));
  if (!row) return null;
  if (!row.bytes) return { purged: true };
  return { bytes: Buffer.from(row.bytes), fileName: pdfFileName(row.title ?? "quote", row.version), sha256: row.sha256 };
}
