const HUBSPOT_API_BASE = "https://api.hubapi.com";
const MAX_RETRIES = 3;

interface HubSpotRequestOptions {
  method?: string;
  body?: unknown;
  params?: Record<string, string>;
  /** Pre-encoded body (multipart file upload); sent as-is without a JSON Content-Type. */
  rawBody?: BodyInit;
}

/** Full-jitter exponential backoff sleep (ms) */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class HubSpotClient {
  private accessToken: string;

  constructor(accessToken: string) {
    this.accessToken = accessToken;
  }

  private async request<T>(
    path: string,
    options: HubSpotRequestOptions = {}
  ): Promise<T> {
    const url = new URL(`${HUBSPOT_API_BASE}${path}`);
    if (options.params) {
      Object.entries(options.params).forEach(([k, v]) =>
        url.searchParams.set(k, v)
      );
    }

    let lastError: HubSpotApiError | null = null;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      const headers: Record<string, string> = { Authorization: `Bearer ${this.accessToken}` };
      if (options.rawBody === undefined) headers["Content-Type"] = "application/json";
      const response = await fetch(url.toString(), {
        method: options.method ?? "GET",
        headers,
        body: options.rawBody ?? (options.body ? JSON.stringify(options.body) : undefined),
      });

      if (response.status === 401) {
        throw new HubSpotAuthError("Access token expired or invalid");
      }

      if (response.status === 429) {
        if (attempt === MAX_RETRIES) {
          const errorBody = await response.text();
          throw new HubSpotApiError(
            `HubSpot API error 429 (rate limited, ${MAX_RETRIES} retries exhausted): ${errorBody}`,
            429
          );
        }
        // Full-jitter: random fraction of the exponential ceiling
        const retryAfterSec = parseInt(response.headers.get("Retry-After") || "0", 10) || 0;
        const jitterMs = Math.random() * Math.pow(2, attempt) * 1000;
        const delayMs = retryAfterSec > 0 ? retryAfterSec * 1000 : jitterMs;
        await sleep(delayMs);
        lastError = new HubSpotApiError(`HubSpot API error 429: rate limited`, 429);
        continue;
      }

      if (!response.ok) {
        const errorBody = await response.text();
        throw new HubSpotApiError(
          `HubSpot API error ${response.status}: ${errorBody}`,
          response.status,
          errorBody
        );
      }

      const text = await response.text();
      return (text ? JSON.parse(text) : undefined) as T;
    }

    // Should not be reachable, but satisfies TypeScript
    throw lastError ?? new HubSpotApiError("HubSpot request failed after retries", 429);
  }

  // ─── CRM Objects ──────────────────────────────────────────────

  async getObjects(
    objectType: string,
    options: {
      limit?: number;
      after?: string;
      properties?: string[];
      filterGroups?: unknown[];
    } = {}
  ) {
    const params: Record<string, string> = {
      limit: String(options.limit ?? 100),
    };
    if (options.after) params.after = options.after;
    if (options.properties) params.properties = options.properties.join(",");

    if (options.filterGroups) {
      return this.request<HubSpotSearchResponse>(
        `/crm/v3/objects/${objectType}/search`,
        { method: "POST", body: { filterGroups: options.filterGroups, limit: options.limit ?? 100, after: options.after, properties: options.properties } }
      );
    }

    return this.request<HubSpotListResponse>(
      `/crm/v3/objects/${objectType}`,
      { params }
    );
  }

  async getObject(objectType: string, id: string, properties?: string[]) {
    const params: Record<string, string> = {};
    if (properties) params.properties = properties.join(",");
    return this.request<HubSpotObject>(
      `/crm/v3/objects/${objectType}/${encodeURIComponent(id)}`,
      { params }
    );
  }

  /**
   * Get a single object with property history for specified properties.
   * HubSpot returns `propertiesWithHistory` containing timestamped values.
   */
  async getObjectWithHistory(
    objectType: string,
    id: string,
    properties: string[],
    propertiesWithHistory: string[]
  ) {
    const params: Record<string, string> = {
      properties: properties.join(","),
      propertiesWithHistory: propertiesWithHistory.join(","),
    };
    return this.request<HubSpotObjectWithHistory>(
      `/crm/v3/objects/${objectType}/${id}`,
      { params }
    );
  }

  /**
   * List objects with property history using the standard list endpoint.
   * Fetches propertiesWithHistory alongside normal properties.
   */
  async getObjectsWithHistory(
    objectType: string,
    options: {
      limit?: number;
      after?: string;
      properties?: string[];
      propertiesWithHistory?: string[];
    } = {}
  ) {
    const params: Record<string, string> = {
      limit: String(options.limit ?? 50),
    };
    if (options.after) params.after = options.after;
    if (options.properties) params.properties = options.properties.join(",");
    if (options.propertiesWithHistory) {
      params.propertiesWithHistory = options.propertiesWithHistory.join(",");
    }

    return this.request<HubSpotListWithHistoryResponse>(
      `/crm/v3/objects/${objectType}`,
      { params }
    );
  }

  // ─── Schema Discovery ─────────────────────────────────────────

  async getObjectSchemas() {
    return this.request<{ results: HubSpotObjectSchema[] }>(
      "/crm/v3/schemas"
    );
  }

  async getProperties(objectType: string) {
    return this.request<{ results: HubSpotProperty[] }>(
      `/crm/v3/properties/${objectType}`
    );
  }

  async getPipelines(objectType: string) {
    return this.request<{ results: HubSpotPipeline[] }>(
      `/crm/v3/pipelines/${objectType}`
    );
  }

  async getOwners() {
    return this.request<{ results: HubSpotOwner[] }>("/crm/v3/owners");
  }

  async getAccountInfo() {
    return this.request<HubSpotAccountInfo>(
      "/account-info/v3/details"
    );
  }

  // ─── Associations ─────────────────────────────────────────────

  async getAssociations(
    fromObjectType: string,
    fromObjectId: string,
    toObjectType: string
  ) {
    return this.request<{ results: HubSpotAssociation[] }>(
      `/crm/v4/objects/${fromObjectType}/${fromObjectId}/associations/${toObjectType}`
    );
  }

  async batchGetAssociations(
    fromObjectType: string,
    toObjectType: string,
    fromObjectIds: string[]
  ) {
    return this.request<{ results: HubSpotBatchAssociationResult[] }>(
      `/crm/v4/associations/${fromObjectType}/${toObjectType}/batch/read`,
      {
        method: "POST",
        body: { inputs: fromObjectIds.map((id) => ({ id })) },
      }
    );
  }

  // ─── CRM Writes ───────────────────────────────────────────────

  async createObject(
    objectType: string,
    properties: Record<string, string>
  ): Promise<HubSpotObject> {
    return this.request<HubSpotObject>(
      `/crm/v3/objects/${objectType}`,
      { method: "POST", body: { properties } }
    );
  }

  async batchCreateObjects(
    objectType: string,
    inputs: { properties: Record<string, string> }[]
  ): Promise<HubSpotBatchCreateResponse> {
    return this.request<HubSpotBatchCreateResponse>(
      `/crm/v3/objects/${objectType}/batch/create`,
      { method: "POST", body: { inputs } }
    );
  }

  async batchCreateAssociations(
    fromObjectType: string,
    toObjectType: string,
    inputs: { from: { id: string }; to: { id: string }; types: { associationCategory: string; associationTypeId: number }[] }[]
  ): Promise<void> {
    await this.request<unknown>(
      `/crm/v4/associations/${fromObjectType}/${toObjectType}/batch/create`,
      { method: "POST", body: { inputs } }
    );
  }

  /**
   * Batch update objects in HubSpot.
   * Uses /crm/v3/objects/{objectType}/batch/update
   * Max 100 records per batch (enforced by caller).
   */
  async batchUpdateObjects(
    objectType: string,
    inputs: { id: string; properties: Record<string, string> }[]
  ): Promise<HubSpotBatchCreateResponse> {
    return this.request<HubSpotBatchCreateResponse>(
      `/crm/v3/objects/${objectType}/batch/update`,
      { method: "POST", body: { inputs } }
    );
  }

  // ─── Quoting writes ─────────────

  async createLineItem(properties: Record<string, string>): Promise<HubSpotObject> {
    return this.createObject("line_items", properties);
  }

  async updateLineItem(id: string, properties: Record<string, string>): Promise<HubSpotObject> {
    return this.request<HubSpotObject>(
      `/crm/v3/objects/line_items/${encodeURIComponent(id)}`,
      { method: "PATCH", body: { properties } }
    );
  }

  async deleteLineItem(id: string): Promise<void> {
    await this.request<unknown>(
      `/crm/v3/objects/line_items/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    );
  }

  async batchCreateLineItems(inputs: Record<string, string>[]): Promise<HubSpotObject[]> {
    if (inputs.length === 0) return [];
    const res = await this.batchCreateObjects("line_items", inputs.map((properties) => ({ properties })));
    return res.results;
  }

  /** HubSpot accepts a negative price and produces a negative amount, so it is refused before the call. */
  async batchUpdateLineItems(
    inputs: { id: string; properties: Record<string, string> }[]
  ): Promise<HubSpotObject[]> {
    if (inputs.length === 0) return [];
    for (const input of inputs) {
      const price = input.properties.price;
      if (price !== undefined && Number(price) < 0) {
        throw new HubSpotApiError(`Refusing to set a negative price (${price}) on line item ${input.id}`, 400);
      }
    }
    const res = await this.batchUpdateObjects("line_items", inputs);
    return res.results;
  }

  async batchArchiveLineItems(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.request<unknown>("/crm/v3/objects/line_items/batch/archive", {
      method: "POST",
      body: { inputs: ids.map((id) => ({ id })) },
    });
  }

  /** Creates a line item already associated with the deal (HUBSPOT_DEFINED line_item→deal typeId 20), so it is never orphaned. */
  async createLineItemOnDeal(dealId: string, properties: Record<string, string>): Promise<HubSpotObject> {
    if (properties.price !== undefined && Number(properties.price) < 0) {
      throw new HubSpotApiError(`Refusing to create a line item with a negative price (${properties.price})`, 400);
    }
    return this.request<HubSpotObject>("/crm/v3/objects/line_items", {
      method: "POST",
      body: {
        properties,
        associations: [{ to: { id: dealId }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 20 }] }],
      },
    });
  }

  /**
   * Reads records by id through batch/read, which reflects writes immediately; the search endpoint
   * lags behind just-created records. Missing ids are absent from the result.
   */
  async batchReadObjects(objectType: string, ids: string[], properties: string[]): Promise<HubSpotObject[]> {
    const results: HubSpotObject[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const res = await this.request<{ results: HubSpotObject[] }>(`/crm/v3/objects/${objectType}/batch/read`, {
        method: "POST",
        body: { properties, inputs: ids.slice(i, i + 100).map((id) => ({ id })) },
      });
      results.push(...res.results);
    }
    return results;
  }

  async createQuote(properties: Record<string, string>): Promise<HubSpotObject> {
    return this.createObject("quotes", properties);
  }

  async patchQuote(quoteId: string, properties: Record<string, string>): Promise<HubSpotObject> {
    return this.request<HubSpotObject>(
      `/crm/v3/objects/quotes/${encodeURIComponent(quoteId)}`,
      { method: "PATCH", body: { properties } }
    );
  }

  async deleteQuote(quoteId: string): Promise<void> {
    await this.request<unknown>(
      `/crm/v3/objects/quotes/${encodeURIComponent(quoteId)}`,
      { method: "DELETE" }
    );
  }

  async listQuoteTemplates(): Promise<HubSpotObject[]> {
    const res = await this.request<HubSpotListResponse>("/crm/v3/objects/quote_template", {
      params: { properties: "hs_name,hs_active,hs_template_type", limit: "100" },
    });
    return res.results;
  }

  async createQuoteProperty(property: {
    name: string;
    label: string;
    type: string;
    fieldType: string;
    groupName: string;
    description?: string;
  }): Promise<unknown> {
    return this.request<unknown>("/crm/v3/properties/quotes", { method: "POST", body: property });
  }

  /** Only for portals that do not calculate deal amount from line items. */
  async updateDeal(dealId: string, properties: Record<string, string>): Promise<HubSpotObject> {
    return this.request<HubSpotObject>(
      `/crm/v3/objects/deals/${encodeURIComponent(dealId)}`,
      { method: "PATCH", body: { properties } }
    );
  }

  /** HUBSPOT_DEFINED typeIds used by quoting: quote→deal 64, quote→quote_template 286, e-sign 702. */
  async associateWithTypeId(
    fromType: string,
    fromId: string,
    toType: string,
    toId: string,
    typeId: number
  ): Promise<unknown> {
    return this.request<unknown>(
      `/crm/v4/objects/${fromType}/${encodeURIComponent(fromId)}/associations/${toType}/${encodeURIComponent(toId)}`,
      { method: "PUT", body: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: typeId }] }
    );
  }

  async associateDefault(fromType: string, fromId: string, toType: string, toId: string): Promise<unknown> {
    return this.request<unknown>(
      `/crm/v4/objects/${fromType}/${encodeURIComponent(fromId)}/associations/default/${toType}/${encodeURIComponent(toId)}`,
      { method: "PUT" }
    );
  }

  /** Note→deal association typeId 214; attachments appear on the deal timeline note. */
  async createDealNote(dealId: string, body: string, attachmentIds?: string[]): Promise<HubSpotObject> {
    const properties: Record<string, string> = {
      hs_note_body: body,
      hs_timestamp: new Date().toISOString(),
    };
    if (attachmentIds && attachmentIds.length > 0) properties.hs_attachment_ids = attachmentIds.join(";");
    return this.request<HubSpotObject>("/crm/v3/objects/notes", {
      method: "POST",
      body: {
        properties,
        associations: [
          { to: { id: dealId }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 214 }] },
        ],
      },
    });
  }

  async uploadFile(
    bytes: Buffer,
    fileName: string,
    folderPath: string,
    contentType = "application/pdf"
  ): Promise<{ id: string; url: string }> {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)], { type: contentType }), fileName);
    form.append("folderPath", folderPath);
    form.append("options", JSON.stringify({ access: "PRIVATE", overwrite: true }));
    const res = await this.request<{ id: string; url?: string }>("/files/v3/files", {
      method: "POST",
      rawBody: form,
    });
    return { id: res.id, url: res.url ?? "" };
  }

  async listAllOwners(): Promise<HubSpotOwner[]> {
    const owners: HubSpotOwner[] = [];
    let after: string | undefined;
    do {
      const params: Record<string, string> = { limit: "100" };
      if (after) params.after = after;
      const page = await this.request<{ results: HubSpotOwner[]; paging?: { next?: { after: string } } }>(
        "/crm/v3/owners",
        { params }
      );
      owners.push(...page.results);
      after = page.paging?.next?.after;
    } while (after);
    return owners;
  }

  // ─── Marketing Campaigns (/marketing/v3) ──────────────────────

  /**
   * List all campaigns from /marketing/v3/campaigns.
   * Requires scope: marketing.campaigns.read (Marketing Hub Professional+)
   * Returns 403 if the portal doesn't have the required scope/tier.
   */
  async getCampaigns(options: { limit?: number; after?: string; updatedAfter?: string } = {}) {
    const params: Record<string, string> = {
      limit: String(options.limit ?? 100),
    };
    if (options.after) params.after = options.after;
    if (options.updatedAfter) params.updatedAfter = options.updatedAfter;

    return this.request<{
      results: HubSpotCampaign[];
      paging?: { next?: { after: string } };
    }>("/marketing/v3/campaigns", { params });
  }

  /**
   * Get aggregate metrics for a campaign over a date range.
   * Returns sessions, influencedContacts, newContactsFirstTouch, newContactsLastTouch.
   */
  async getCampaignMetrics(
    campaignGuid: string,
    startDate: string,
    endDate: string
  ) {
    return this.request<HubSpotCampaignMetrics>(
      `/marketing/v3/campaigns/${campaignGuid}/reports/metrics`,
      { params: { startDate, endDate } }
    );
  }

  // ─── Token Management ─────────────────────────────────────────

  static async refreshToken(refreshToken: string): Promise<{
    access_token: string;
    refresh_token: string;
    expires_in: number;
  }> {
    const { getHubSpotCredentials } = await import("@/lib/auth/credentials");
    const creds = await getHubSpotCredentials();
    if (!creds) throw new HubSpotAuthError("HubSpot OAuth not configured");

    const response = await fetch("https://api.hubapi.com/oauth/v1/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        refresh_token: refreshToken,
      }),
    });

    if (!response.ok) {
      throw new HubSpotAuthError("Failed to refresh token");
    }

    return response.json();
  }
}

// ─── Types ────────────────────────────────────────────────────────

export interface HubSpotObject {
  id: string;
  properties: Record<string, string | null>;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
}

export interface HubSpotListResponse {
  results: HubSpotObject[];
  paging?: { next?: { after: string } };
}

export interface HubSpotSearchResponse {
  total: number;
  results: HubSpotObject[];
  paging?: { next?: { after: string } };
}

export interface HubSpotObjectSchema {
  id: string;
  name: string;
  labels: { singular: string; plural: string };
  properties: HubSpotProperty[];
}

export interface HubSpotProperty {
  name: string;
  label: string;
  type: string;
  fieldType: string;
  groupName: string;
  options?: { label: string; value: string }[];
}

export interface HubSpotPipeline {
  id: string;
  label: string;
  stages: { id: string; label: string; displayOrder: number; metadata: { probability: string } }[];
}

export interface HubSpotOwner {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
}

export interface HubSpotAccountInfo {
  portalId: number;
  uiDomain: string;
  companyCurrency: string;
  timeZone: string;
}

export interface HubSpotAssociation {
  toObjectId: string;
  associationTypes: { category: string; typeId: number; label: string }[];
}

export interface HubSpotBatchCreateResponse {
  status: string;
  results: HubSpotObject[];
  requestedAt?: string;
  completedAt?: string;
}

export interface HubSpotBatchAssociationResult {
  from: { id: string };
  to: { toObjectId: string; associationTypes: { category: string; typeId: number }[] }[];
}

export interface HubSpotPropertyHistoryEntry {
  value: string;
  timestamp: string;
  sourceType: string;
  sourceId: string | null;
}

export interface HubSpotObjectWithHistory extends HubSpotObject {
  propertiesWithHistory: Record<string, HubSpotPropertyHistoryEntry[]>;
}

export interface HubSpotListWithHistoryResponse {
  results: HubSpotObjectWithHistory[];
  paging?: { next?: { after: string } };
}

export interface HubSpotCampaign {
  id: string;
  properties: {
    hs_name?: string;
    hs_start_date?: string;
    hs_end_date?: string;
    hs_campaign_status?: string;
    hs_utm?: string;
    hs_currency_code?: string;
    hs_budget_items_sum_amount?: string;
    hs_spend_items_sum_amount?: string;
    hs_notes?: string;
    [key: string]: string | undefined;
  };
  createdAt: string;
  updatedAt: string;
}

export interface HubSpotCampaignMetrics {
  sessions?: number;
  influencedContacts?: number;
  newContactsFirstTouch?: number;
  newContactsLastTouch?: number;
}

// ─── Errors ───────────────────────────────────────────────────────

export class HubSpotAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HubSpotAuthError";
  }
}

export class HubSpotApiError extends Error {
  status: number;
  body?: string;
  constructor(message: string, status: number, body?: string) {
    super(message);
    this.name = "HubSpotApiError";
    this.status = status;
    this.body = body;
  }
}
