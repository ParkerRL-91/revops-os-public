/**
 * Browser client for the Quoting pages: same-origin fetches against /api/quoting/*.
 * Where a route answers in the org-scoped shape, the adapters here turn it into the shape the
 * quoting components were written against.
 */
import type {
  QuotingApprovalDetail,
  QuotingApprovalSubmitRequest,
  QuotingBoardResponse,
  QuotingBoardView,
  QuotingContext,
  QuotingDealSearchResponse,
  QuotingEvaluateResponse,
  QuotingExportResponse,
  QuotingExportVersion,
  QuotingRetryAttachResponse,
  QuotingVariableNames,
  QuoteDetail,
  QuoteSummary,
} from "./types";

import type { StagedLine } from "./staged-lines";
import type { CatalogProduct } from "./products";
import type { StagedPricingResult } from "./staged-pricing";
import type { PushConflict, PushMismatch, PlannedCreate } from "./line-push";
import type { TermCheck } from "./term-check";
import type { ShapeChange } from "./term-lines";

export type * from "./types";

/** The code the context route returns when HubSpot no longer has the deal (deleted or merged). */
export const ORPHANED_DEAL_CODE = "hubspot_not_found";

export class QuotingRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "QuotingRequestError";
  }
}

async function failure(response: Response): Promise<QuotingRequestError> {
  let message = `HTTP ${response.status}`;
  let code: string | undefined;
  try {
    const body = await response.json();
    message = body.error || body.message || message;
    if (typeof body.code === "string") code = body.code;
  } catch {
    // no JSON body: keep the status-derived message
  }
  return new QuotingRequestError(message, response.status, code);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: "include", headers: { "Content-Type": "application/json" }, ...init });
  if (!response.ok) throw await failure(response);
  return response.json() as Promise<T>;
}

const enc = encodeURIComponent;
const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

export const quotingApi = {
  getContext(dealId: string, templateId?: string): Promise<QuotingContext> {
    return request<QuotingContext>(`/api/quoting/context/${enc(dealId)}${templateId ? `?templateId=${enc(templateId)}` : ""}`);
  },
  evaluate(dealId: string): Promise<QuotingEvaluateResponse> {
    return request<QuotingEvaluateResponse>(`/api/quoting/evaluate/${enc(dealId)}`);
  },
};

interface DealSearchRow {
  dealId: string;
  dealName: string;
  amount: string | null;
}

export const quotingDealsApi = {
  async search(query: string): Promise<QuotingDealSearchResponse> {
    const { deals } = await request<{ deals: DealSearchRow[] }>(`/api/quoting/deals/search?q=${enc(query)}`);
    return {
      configured: true,
      results: deals.map((d) => ({
        id: d.dealId,
        dealname: d.dealName,
        amount: d.amount !== null && Number.isFinite(Number(d.amount)) ? Number(d.amount) : null,
        currency: null,
        closedate: null,
        recent: false,
      })),
    };
  },
};

export const quotingQuotesApi = {
  async list(dealId: string): Promise<QuoteSummary[]> {
    return (await request<{ quotes: QuoteSummary[] }>(`/api/quoting/quotes?dealId=${enc(dealId)}`)).quotes;
  },
  async create(body: { dealId: string; name: string; makePrimary: boolean }): Promise<QuoteSummary> {
    return (await request<{ quote: QuoteSummary }>("/api/quoting/quotes", post(body))).quote;
  },
  async get(quoteId: string): Promise<QuoteDetail> {
    return (await request<{ quote: QuoteDetail }>(`/api/quoting/quotes/${enc(quoteId)}`)).quote;
  },
  async put(body: { quoteId: string; name?: string; payload: unknown; contextLoadedAt: string }): Promise<void> {
    await request<{ quote: QuoteSummary }>(`/api/quoting/quotes/${enc(body.quoteId)}`, {
      method: "PUT",
      body: JSON.stringify({ name: body.name, payload: body.payload, contextLoadedAt: body.contextLoadedAt }),
    });
  },
  async setPrimary(quoteId: string): Promise<void> {
    await request<{ ok: true }>(`/api/quoting/quotes/${enc(quoteId)}/primary`, { method: "POST" });
  },
  async remove(quoteId: string): Promise<void> {
    await request<{ ok: true }>(`/api/quoting/quotes/${enc(quoteId)}`, { method: "DELETE" });
  },
};

interface VersionRow {
  id: string;
  version: number;
  exportedAt: string;
  exportedByUserId: string | null;
  exportedByName: string | null;
  current: boolean;
  superseded: boolean;
  approvalRef: string | null;
  pdfAvailable: boolean;
}

export const quotingExportApi = {
  export(body: { quoteId: string; buildId: string }): Promise<QuotingExportResponse> {
    return request<QuotingExportResponse>("/api/quoting/export", post(body));
  },
  async previewBlob(quoteId: string): Promise<Blob> {
    const response = await fetch("/api/quoting/export/preview", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quoteId }),
    });
    if (!response.ok) throw await failure(response);
    return response.blob();
  },
  async versions(dealId: string, quoteId?: string): Promise<QuotingExportVersion[]> {
    const query = quoteId ? `quoteId=${enc(quoteId)}` : `dealId=${enc(dealId)}`;
    const { versions } = await request<{ versions: VersionRow[] }>(`/api/quoting/export/versions?${query}`);
    return versions.map((v) => ({
      version: v.version,
      exportedAt: v.exportedAt,
      exportedByUserId: v.exportedByUserId,
      exportedByName: v.exportedByName,
      current: v.current,
      superseded: v.superseded,
      approvalHash: v.approvalRef,
      downloadUrl: `/api/quoting/export/${enc(v.id)}/pdf`,
      pdfAvailable: v.pdfAvailable,
    }));
  },
  retryAttach(buildId: string): Promise<QuotingRetryAttachResponse> {
    return request<QuotingRetryAttachResponse>("/api/quoting/export/retry-attach", post({ buildId }));
  },
};

export const quotingApprovalsApi = {
  get(ref: string): Promise<QuotingApprovalDetail> {
    return request<QuotingApprovalDetail>(`/api/quoting/approvals/review/${enc(ref)}`);
  },
  async submit(body: Pick<QuotingApprovalSubmitRequest, "buildId"> & { quoteId: string }): Promise<QuotingApprovalDetail> {
    const { buildId } = await request<{ buildId: string }>("/api/quoting/approvals", post(body));
    return this.get(buildId);
  },
  async decide(
    buildRowId: string,
    decision: { decision: "approve" | "reject"; reason?: string; sectionAnchor?: string },
  ): Promise<QuotingApprovalDetail> {
    await request<unknown>(`/api/quoting/approvals/${enc(buildRowId)}/decide`, post(decision));
    return this.get(buildRowId);
  },
};

export const quotingBoardApi = {
  get(view?: QuotingBoardView): Promise<QuotingBoardResponse> {
    return request<QuotingBoardResponse>(`/api/quoting/quotes/board${view ? `?view=${enc(view)}` : ""}`);
  },
};

export const quotingVariablesApi = {
  names(): Promise<QuotingVariableNames> {
    return request<QuotingVariableNames>("/api/quoting/variables/names");
  },
};

export interface QuoteLinesPushResult {
  status: "pushed" | "verify_failed";
  created: PlannedCreate[];
  updated: number;
  archived: number;
  runId: string | null;
  repriceStatus: "NOOP" | "WRITTEN" | "SKIPPED";
  mismatches: PushMismatch[];
  lines: StagedLine[];
  /** Term lines merged into one HubSpot line or written per year, and HubSpot's own TCV / ACV check. */
  shapeChanges?: ShapeChange[];
  termCheck?: TermCheck | null;
}

/** The push's refusal or failure, with what the panel needs to explain it. */
export class QuoteLinesPushError extends QuotingRequestError {
  constructor(
    message: string,
    status: number,
    code: string | undefined,
    readonly body: {
      quotes?: Array<{ quoteId: string | null; name: string; state: string; buildId: string }>;
      conflicts?: PushConflict[];
      problems?: Array<{ key: string; message: string }>;
      mismatches?: PushMismatch[];
      completed?: { created: number; createTotal: number; updated: boolean; archived: boolean; repriced: boolean };
      lines?: StagedLine[];
    },
  ) {
    super(message, status, code);
    this.name = "QuoteLinesPushError";
  }
}

export const quoteLinesApi = {
  live(quoteId: string): Promise<{ currency: string; lines: StagedLine[] }> {
    return request<{ currency: string; lines: StagedLine[] }>(`/api/quoting/quotes/${enc(quoteId)}/lines`);
  },
  async products(currency: string): Promise<CatalogProduct[]> {
    return (await request<{ products: CatalogProduct[] }>(`/api/quoting/products?currency=${enc(currency)}`)).products;
  },
  async save(quoteId: string, lines: StagedLine[]): Promise<void> {
    await request<{ lines: StagedLine[] }>(`/api/quoting/quotes/${enc(quoteId)}/lines`, { method: "PUT", body: JSON.stringify({ lines }) });
  },
  price(quoteId: string, lines: StagedLine[]): Promise<StagedPricingResult> {
    return request<StagedPricingResult>(`/api/quoting/quotes/${enc(quoteId)}/lines/price`, post({ lines }));
  },
  async push(quoteId: string): Promise<QuoteLinesPushResult> {
    const response = await fetch(`/api/quoting/quotes/${enc(quoteId)}/lines/push`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new QuoteLinesPushError(body.error || `HTTP ${response.status}`, response.status, body.code, body);
    return body as QuoteLinesPushResult;
  },
  /** Pins a line at a price (a price override): used to keep a price edited in HubSpot. */
  async pin(body: { dealId: string; lineItemId: string; sku: string | null; overridePrice: number; currency: string; reason: string }): Promise<void> {
    await request<unknown>("/api/quoting/pricing/overrides", post(body));
  },
  async withdrawApproval(buildId: string): Promise<void> {
    await request<{ ok: true }>(`/api/quoting/approvals/${enc(buildId)}/withdraw`, { method: "POST" });
  },
};
