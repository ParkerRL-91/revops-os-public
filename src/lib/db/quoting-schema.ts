/**
 * Quoting module tables.
 *
 * Every table carries a NOT NULL org_id with an index; settings and branding
 * are one row per org. Users, sessions, the HubSpot connection token and the audit log come from
 * the core app (RevOps users, the org's OAuth token and logAuditEvent).
 * Money is numeric, never real. Guarded by src/lib/quoting/seed.db.test.ts.
 */
import {
  boolean,
  customType,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organizations, users } from "./schema";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

const orgId = () =>
  uuid("org_id")
    .notNull()
    .references(() => organizations.id);

const timestamps = () => ({
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ─── Teams (TEAMS access mode) ───────────────────────────────────

export const quotingTeams = pgTable(
  "quoting_teams",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    name: varchar("name", { length: 200 }).notNull(),
    ...timestamps(),
  },
  (t) => [uniqueIndex("idx_quoting_teams_org_name").on(t.orgId, t.name)]
);

export const quotingTeamMembers = pgTable(
  "quoting_team_members",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    teamId: uuid("team_id")
      .notNull()
      .references(() => quotingTeams.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("idx_quoting_team_members_team_user").on(t.teamId, t.userId),
    index("idx_quoting_team_members_org_user").on(t.orgId, t.userId),
  ]
);

// ─── Content: sections, templates, variables ─────────────────────

export const quotingSections = pgTable(
  "quoting_sections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    /** Business key `section_id`, unique per org; templates reference it. */
    sectionKey: varchar("section_key", { length: 100 }).notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    body: text("body").notNull(),
    ruleJson: jsonb("rule_json"),
    sortOrder: integer("sort_order").notNull(),
    defaultOn: boolean("default_on").notNull().default(false),
    active: boolean("active").notNull().default(true),
    isBuiltin: boolean("is_builtin").notNull().default(false),
    notes: text("notes"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("idx_quoting_sections_org_key").on(t.orgId, t.sectionKey),
    index("idx_quoting_sections_org_active_sort").on(t.orgId, t.active, t.sortOrder),
  ]
);

export const quotingTemplates = pgTable(
  "quoting_templates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    name: varchar("name", { length: 255 }).notNull(),
    description: text("description"),
    active: boolean("active").notNull().default(true),
    isDefault: boolean("is_default").notNull().default(false),
    isBuiltin: boolean("is_builtin").notNull().default(false),
    columnConfig: jsonb("column_config").notNull(),
    headerConfig: jsonb("header_config").notNull(),
    styleConfig: jsonb("style_config"),
    /** Bumped on every edit; builds record the version they were made from. */
    version: integer("version").notNull().default(1),
    ...timestamps(),
  },
  (t) => [index("idx_quoting_templates_org_active").on(t.orgId, t.active)]
);

export const quotingTemplateSections = pgTable(
  "quoting_template_sections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    templateId: uuid("template_id")
      .notNull()
      .references(() => quotingTemplates.id, { onDelete: "cascade" }),
    sectionKey: varchar("section_key", { length: 100 }).notNull(),
    sortOrder: integer("sort_order").notNull(),
    mandatory: boolean("mandatory").notNull().default(false),
    defaultOn: boolean("default_on"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("idx_quoting_template_sections_template_key").on(t.templateId, t.sectionKey),
    index("idx_quoting_template_sections_org").on(t.orgId),
  ]
);

export const quotingVariables = pgTable(
  "quoting_variables",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    name: varchar("name", { length: 100 }).notNull(),
    value: text("value").notNull(),
    description: text("description"),
    active: boolean("active").notNull().default(true),
    isBuiltin: boolean("is_builtin").notNull().default(false),
    ...timestamps(),
  },
  (t) => [uniqueIndex("idx_quoting_variables_org_name").on(t.orgId, t.name)]
);

// ─── Per-org settings and branding ────────────

export const quotingSettings = pgTable(
  "quoting_settings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    approvalThresholdAmount: numeric("approval_threshold_amount", { precision: 14, scale: 2 }),
    requireApprovalOnOverride: boolean("require_approval_on_override").notNull().default(true),
    requireApprovalAlways: boolean("require_approval_always").notNull().default(false),
    styleLocked: boolean("style_locked").notNull().default(false),
    /** Ordered approval chain: [{ approverUserIds | role, label }]. */
    approvalChain: jsonb("approval_chain").notNull().default([]),
    staleApprovalHours: integer("stale_approval_hours").notNull().default(48),
    autoRepriceEnabled: boolean("auto_reprice_enabled").notNull().default(false),
    /** deal | quote */
    repriceWriteTarget: varchar("reprice_write_target", { length: 20 }).notNull().default("deal"),
    maxDiscountPercent: numeric("max_discount_percent", { precision: 5, scale: 2 }),
    webhookSecretEncrypted: text("webhook_secret_encrypted"),
    /** OPEN | QUOTE_OWNERSHIP | DEAL_OWNERSHIP | TEAMS */
    accessMode: varchar("access_mode", { length: 30 }).notNull().default("OPEN"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("idx_quoting_settings_org").on(t.orgId)]
);

export const quotingBranding = pgTable(
  "quoting_branding",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    logoData: bytea("logo_data"),
    logoMimeType: varchar("logo_mime_type", { length: 100 }),
    ...timestamps(),
  },
  (t) => [uniqueIndex("idx_quoting_branding_org").on(t.orgId)]
);

// ─── Quotes, builds (claims), approvals, versions ────────────────

export const quotingQuotes = pgTable(
  "quoting_quotes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    dealId: varchar("deal_id", { length: 50 }).notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    dealOwnerId: varchar("deal_owner_id", { length: 50 }),
    teamId: uuid("team_id").references(() => quotingTeams.id, { onDelete: "set null" }),
    name: varchar("name", { length: 255 }).notNull(),
    /** draft | pending_approval | approved | rejected | exported */
    status: varchar("status", { length: 30 }).notNull().default("draft"),
    isPrimary: boolean("is_primary").notNull().default(false),
    /** sha256 of the canonical draft payload; approvals and exports compare against it. */
    contentHash: varchar("content_hash", { length: 64 }),
    payload: jsonb("payload"),
    contextLoadedAt: timestamp("context_loaded_at"),
    ...timestamps(),
  },
  (t) => [
    index("idx_quoting_quotes_org_deal").on(t.orgId, t.dealId),
    index("idx_quoting_quotes_org_owner").on(t.orgId, t.createdByUserId),
    uniqueIndex("uq_quoting_quotes_one_primary_per_deal").on(t.orgId, t.dealId).where(sql`${t.isPrimary}`),
  ]
);

export const quotingQuoteBuilds = pgTable(
  "quoting_quote_builds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    /** Idempotency key claimed PENDING before any HubSpot write (build claims). */
    buildKey: varchar("build_key", { length: 100 }).notNull(),
    dealId: varchar("deal_id", { length: 50 }).notNull(),
    dealOwnerId: varchar("deal_owner_id", { length: 50 }),
    hubspotQuoteId: varchar("hubspot_quote_id", { length: 50 }),
    quoteId: uuid("quote_id").references(() => quotingQuotes.id, { onDelete: "cascade" }),
    /** PENDING | CREATED | FAILED */
    status: varchar("status", { length: 20 }).notNull().default("PENDING"),
    title: text("title"),
    validUntil: date("valid_until"),
    comments: text("comments"),
    templateId: uuid("template_id").references(() => quotingTemplates.id, { onDelete: "set null" }),
    templateVersion: integer("template_version"),
    /** DRAFT | PENDING_APPROVAL | APPROVED | REJECTED | EXPORTED */
    approvalState: varchar("approval_state", { length: 30 }).notNull().default("DRAFT"),
    approvedContentHash: varchar("approved_content_hash", { length: 64 }),
    approvedSnapshot: jsonb("approved_snapshot"),
    exportedContentHash: varchar("exported_content_hash", { length: 64 }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    hubspotFileId: varchar("hubspot_file_id", { length: 50 }),
    hubspotFileUrl: text("hubspot_file_url"),
    attachError: text("attach_error"),
    exportedAt: timestamp("exported_at"),
    exportedByUserId: uuid("exported_by_user_id").references(() => users.id),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("idx_quoting_quote_builds_org_key").on(t.orgId, t.buildKey),
    index("idx_quoting_quote_builds_org_deal").on(t.orgId, t.dealId),
    index("idx_quoting_quote_builds_org_status").on(t.orgId, t.status),
  ]
);

export const quotingApprovals = pgTable(
  "quoting_approvals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    buildId: uuid("build_id")
      .notNull()
      .references(() => quotingQuoteBuilds.id, { onDelete: "cascade" }),
    stepOrder: integer("step_order").notNull(),
    approverUserId: uuid("approver_user_id").references(() => users.id),
    approverGroup: jsonb("approver_group"),
    /** PENDING | APPROVED | REJECTED | SKIPPED */
    state: varchar("state", { length: 20 }).notNull().default("PENDING"),
    reason: text("reason"),
    sectionAnchor: varchar("section_anchor", { length: 100 }),
    contentHash: varchar("content_hash", { length: 64 }).notNull(),
    selfApproved: boolean("self_approved").notNull().default(false),
    decidedByUserId: uuid("decided_by_user_id").references(() => users.id),
    decidedAt: timestamp("decided_at"),
    ...timestamps(),
  },
  (t) => [
    index("idx_quoting_approvals_build_step").on(t.buildId, t.stepOrder),
    index("idx_quoting_approvals_org_state").on(t.orgId, t.state),
  ]
);

export const quotingPdfDocuments = pgTable(
  "quoting_pdf_documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    buildId: uuid("build_id").references(() => quotingQuoteBuilds.id, { onDelete: "set null" }),
    quoteId: uuid("quote_id").references(() => quotingQuotes.id, { onDelete: "set null" }),
    version: integer("version").notNull(),
    bytes: bytea("bytes"),
    sha256: varchar("sha256", { length: 64 }).notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    mimeType: varchar("mime_type", { length: 100 }).notNull().default("application/pdf"),
    /** Retention sweep nulls `bytes` after this; the row (hash, version) stays as evidence. */
    retainUntil: timestamp("retain_until"),
    purgedAt: timestamp("purged_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("idx_quoting_pdf_documents_org_quote").on(t.orgId, t.quoteId),
    index("idx_quoting_pdf_documents_org_retain").on(t.orgId, t.retainUntil),
  ]
);

export const quotingExportVersions = pgTable(
  "quoting_export_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    dealId: varchar("deal_id", { length: 50 }).notNull(),
    quoteId: uuid("quote_id").references(() => quotingQuotes.id, { onDelete: "cascade" }),
    lineageKey: varchar("lineage_key", { length: 150 }).notNull(),
    version: integer("version").notNull(),
    buildId: uuid("build_id")
      .notNull()
      .references(() => quotingQuoteBuilds.id, { onDelete: "cascade" }),
    pdfDocumentId: uuid("pdf_id").references(() => quotingPdfDocuments.id, { onDelete: "set null" }),
    hubspotFileId: varchar("hubspot_file_id", { length: 50 }),
    hubspotFileUrl: text("hubspot_file_url"),
    approvalRef: varchar("approval_ref", { length: 100 }),
    exportedAt: timestamp("exported_at").notNull().defaultNow(),
    exportedByUserId: uuid("exported_by_user_id").references(() => users.id),
    supersededById: uuid("superseded_by_id"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("idx_quoting_export_versions_quote_version").on(t.quoteId, t.version),
    index("idx_quoting_export_versions_org_lineage").on(t.orgId, t.lineageKey, t.version),
  ]
);

/** Dedupe log for quoting notifications delivered through the notifications engine. */
export const quotingNotificationLog = pgTable(
  "quoting_notification_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    buildId: uuid("build_id").references(() => quotingQuoteBuilds.id, { onDelete: "cascade" }),
    /** SUBMITTED | APPROVED | REJECTED | STALE_APPROVAL | QUOTE_EXPIRED */
    type: varchar("type", { length: 30 }).notNull(),
    sentAt: timestamp("sent_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("idx_quoting_notification_log_user_build_type").on(t.userId, t.buildId, t.type),
    index("idx_quoting_notification_log_org").on(t.orgId),
  ]
);

export const quotingNotes = pgTable(
  "quoting_notes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    dealId: varchar("deal_id", { length: 50 }),
    dealName: varchar("deal_name", { length: 255 }),
    body: text("body").notNull(),
    color: varchar("color", { length: 20 }).notNull().default("neutral"),
    ...timestamps(),
  },
  (t) => [index("idx_quoting_notes_org_user").on(t.orgId, t.userId, t.updatedAt)]
);

// ─── Pricing ─────────────────────────────────────────────────────

export const quotingPricingRules = pgTable(
  "quoting_pricing_rules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    name: varchar("name", { length: 255 }).notNull(),
    description: text("description"),
    active: boolean("active").notNull().default(true),
    priority: integer("priority").notNull(),
    ruleJson: jsonb("rule_json").notNull(),
    isBuiltin: boolean("is_builtin").notNull().default(false),
    ...timestamps(),
  },
  (t) => [index("idx_quoting_pricing_rules_org_active_priority").on(t.orgId, t.active, t.priority)]
);

export const quotingPricingRuns = pgTable(
  "quoting_pricing_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    dealId: varchar("deal_id", { length: 50 }).notNull(),
    /** card | webhook | dry_run */
    trigger: varchar("trigger", { length: 20 }).notNull(),
    inputHash: varchar("input_hash", { length: 64 }).notNull(),
    resultJson: jsonb("result_json").notNull(),
    /** COMPUTED | WRITTEN | NOOP | FAILED */
    status: varchar("status", { length: 20 }).notNull(),
    error: text("error"),
    writtenAt: timestamp("written_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("idx_quoting_pricing_runs_org_deal").on(t.orgId, t.dealId, t.createdAt)]
);

export const quotingPriceOverrides = pgTable(
  "quoting_price_overrides",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    dealId: varchar("deal_id", { length: 50 }).notNull(),
    lineItemId: varchar("line_item_id", { length: 50 }).notNull(),
    sku: varchar("sku", { length: 100 }),
    overridePrice: numeric("override_price", { precision: 14, scale: 2 }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    reason: text("reason").notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    /** PENDING | APPROVED | REJECTED | EXPIRED */
    status: varchar("status", { length: 20 }).notNull().default("PENDING"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at"),
  },
  (t) => [
    index("idx_quoting_price_overrides_org_deal_status").on(t.orgId, t.dealId, t.status),
    index("idx_quoting_price_overrides_deal_line_status").on(t.dealId, t.lineItemId, t.status),
  ]
);

/**
 * Named price books : for example "Standard", "Standard - Europe"
 * and "Partner". `when` is a pricing-rule condition on the deal and company (null matches
 * every deal); for each product the highest-priority matching book with an active entry prices it.
 * A book's condition and priority can change only while it has no active entry.
 */
export const quotingPriceBooks = pgTable(
  "quoting_price_books",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    name: varchar("name", { length: 120 }).notNull(),
    description: text("description"),
    when: jsonb("when"),
    /** Lower is checked first. */
    priority: integer("priority").notNull().default(100),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id),
    ...timestamps(),
  },
  (t) => [uniqueIndex("uq_quoting_price_books_org_name").on(t.orgId, t.name), index("idx_quoting_price_books_org_priority").on(t.orgId, t.priority)]
);

/**
 * Product price book entry: a HubSpot product's default pricing model in one book.
 * `steps` is one engine price action then discount actions; `min_line` is the product minimum, a
 * floor on the final line amount after deal rules. Saved inactive. An edit to an active entry waits
 * in the draft columns until an admin applies it through a preview token.
 */
export const quotingProductPrices = pgTable(
  "quoting_product_prices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    bookId: uuid("book_id")
      .notNull()
      .references(() => quotingPriceBooks.id, { onDelete: "cascade" }),
    productId: varchar("product_id", { length: 30 }).notNull(),
    productName: text("product_name").notNull(),
    productSku: varchar("product_sku", { length: 100 }),
    steps: jsonb("steps").notNull(),
    minLine: jsonb("min_line"),
    active: boolean("active").notNull().default(false),
    draftSteps: jsonb("draft_steps"),
    draftMinLine: jsonb("draft_min_line"),
    draftByUserId: uuid("draft_by_user_id").references(() => users.id),
    draftAt: timestamp("draft_at"),
    version: integer("version").notNull().default(1),
    notes: text("notes"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("uq_quoting_product_prices_org_book_product").on(t.orgId, t.bookId, t.productId),
    index("idx_quoting_product_prices_org_active").on(t.orgId, t.active),
  ]
);

/** Single-use, 10-minute tokens that bind an activation, draft application or deactivation to the exact previewed steps. */
export const quotingPriceBookPreviews = pgTable(
  "quoting_price_book_previews",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    bookId: uuid("book_id")
      .notNull()
      .references(() => quotingPriceBooks.id, { onDelete: "cascade" }),
    productId: varchar("product_id", { length: 30 }).notNull(),
    /** activate | apply_draft | deactivate */
    action: varchar("action", { length: 20 }).notNull(),
    stepsHash: varchar("steps_hash", { length: 64 }).notNull(),
    version: integer("version").notNull(),
    /** RUNNING | DONE | FAILED; the impact result is stored with the token. */
    status: varchar("status", { length: 20 }).notNull().default("RUNNING"),
    result: jsonb("result"),
    error: text("error"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    usedAt: timestamp("used_at"),
  },
  (t) => [index("idx_quoting_price_book_previews_org_product").on(t.orgId, t.productId)]
);

/** The contract year and uplift of a pushed multi-year line, reapplied after the price book. */
export const quotingLineTerms = pgTable(
  "quoting_line_terms",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: orgId(),
    lineItemId: varchar("line_item_id", { length: 50 }).notNull(),
    dealId: varchar("deal_id", { length: 50 }).notNull(),
    upliftPercent: numeric("uplift_percent", { precision: 5, scale: 2 }).notNull(),
    yearIndex: integer("year_index").notNull(),
    /** push | admin */
    source: varchar("source", { length: 10 }).notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("uq_quoting_line_terms_org_line").on(t.orgId, t.lineItemId),
    index("idx_quoting_line_terms_org_deal").on(t.orgId, t.dealId),
  ]
);
