/**
 * GTM Hub tables.
 *
 * Separate from `crm_objects` by necessity, not preference. That table is HubSpot-shaped by
 * assumption: its id column is `hubspot_id`, its `object_type` is validated against six HubSpot
 * types in a dozen places, `sync_cursors` has no provider dimension, and its only writer is the
 * sync engine — which hard-deletes any row the latest full sync did not see. An external company
 * stored there would insert fine, be invisible to the query API, and then quietly disappear.
 *
 * Conventions follow forecast-schema.ts: uuid primary keys, an org_id foreign key on every
 * table, explicit varchar lengths, idx_<table>_<cols> index names.
 *
 * Two rules this file must not break:
 *
 *   Money and credits are `numeric`, never `real`. Migration 0003 exists solely to undo that
 *   mistake on the forecast tables, and rev_rec_schedules.total_amount is still paying for it.
 *
 *   Every table carries org_id. This database has no row-level security — with-tenant.ts still
 *   holds the TODO where it would go — so isolation is one hand-written filter per query, and a
 *   table without the column makes that impossible to write.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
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
import { organizations, recipes, users } from "./schema";

// ─── Provider credentials ────────────────────────────────────────

/**
 * One provider per org. Per-org deliberately: `app_config` is global, and extra columns on
 * `organizations` would put a key with spend authority on the row every request already loads.
 */
export const gtmSources = pgTable(
  "gtm_sources",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    provider: varchar("provider", { length: 50 }).notNull(),
    displayName: varchar("display_name", { length: 100 }),
    /** Encrypted through src/lib/crypto.ts, which refuses the built-in dev key in production. */
    credentialsEncrypted: text("credentials_encrypted"),
    /** What verify() last reported this account may do. The plan's ceiling, not the adapter's. */
    capabilitiesSnapshot: jsonb("capabilities_snapshot"),
    adapterVersion: varchar("adapter_version", { length: 20 }),
    /** unverified | ok | invalid_key | insufficient_plan | error */
    status: varchar("status", { length: 30 }).notNull().default("unverified"),
    statusReason: text("status_reason"),
    lastVerifiedAt: timestamp("last_verified_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_gtm_sources_org_provider").on(table.orgId, table.provider),
    index("idx_gtm_sources_org").on(table.orgId),
  ]
);

// ─── Spend ───────────────────────────────────────────────────────

/**
 * The spend gate: one row per org, provider, unit and period, holding a cap and the amount used.
 *
 * The cap is enforced by a single conditional UPDATE
 * (`SET used = used + :est WHERE cap IS NULL OR used + :est <= cap`) and never by reading the
 * row and then writing it. Two concurrent runs that both read "900 of 1000 used" will both
 * conclude they fit, and the cap that existed to prevent exactly that is passed.
 */
export const gtmCreditPeriods = pgTable(
  "gtm_credit_periods",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    provider: varchar("provider", { length: 50 }).notNull(),
    unit: varchar("unit", { length: 20 }).notNull().default("credit"),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }),
    /** NULL is uncapped. Numeric rather than integer: a provider may bill fractional units. */
    cap: numeric("cap", { precision: 20, scale: 4 }),
    used: numeric("used", { precision: 20, scale: 4 }).notNull().default("0"),
    /** The provider's own reported balance. The only figure worth reconciling against. */
    balanceReported: numeric("balance_reported", { precision: 20, scale: 4 }),
    balanceReportedAt: timestamp("balance_reported_at"),
    /** Set once when spend first reaches 80% / 100% of the cap this period. */
    alerted80At: timestamp("alerted_80_at"),
    alerted100At: timestamp("alerted_100_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_gtm_credit_periods_unique").on(
      table.orgId,
      table.provider,
      table.unit,
      table.periodStart
    ),
    index("idx_gtm_credit_periods_org").on(table.orgId),
  ]
);

/**
 * Append-only record of every reservation and settlement. The period row is the gate; this is
 * how it got where it is, and what you hold a provider invoice against.
 */
export const gtmCreditLedger = pgTable(
  "gtm_credit_ledger",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    provider: varchar("provider", { length: 50 }).notNull(),
    periodId: uuid("period_id").references(() => gtmCreditPeriods.id),
    runId: uuid("run_id"),
    /** What spent it: run | monitor | reveal, and that thing's id. */
    scopeType: varchar("scope_type", { length: 20 }),
    scopeId: varchar("scope_id", { length: 100 }),
    budgetId: uuid("budget_id"),
    /** reserve | settle | release | adjust */
    entryType: varchar("entry_type", { length: 20 }).notNull(),
    operation: varchar("operation", { length: 50 }),
    estimated: numeric("estimated", { precision: 20, scale: 4 }),
    actual: numeric("actual", { precision: 20, scale: 4 }),
    /** False when the estimate rested on a rate we inferred rather than one the provider states. */
    estimateVerified: boolean("estimate_verified"),
    balanceReported: numeric("balance_reported", { precision: 20, scale: 4 }),
    providerRequestId: varchar("provider_request_id", { length: 100 }),
    /**
     * A call that may have been billed but whose response was lost. The Apollo client raises
     * exactly this case rather than retrying, because a retry buys the same enrichment twice.
     */
    maybeCharged: boolean("maybe_charged").notNull().default(false),
    note: text("note"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("idx_gtm_credit_ledger_org_created").on(table.orgId, table.createdAt),
    index("idx_gtm_credit_ledger_run").on(table.runId),
    index("idx_gtm_credit_ledger_period").on(table.periodId),
  ]
);

// ─── Credit policy and budgets ──────────────

/**
 * The org's standing credit policy for a provider. The monthly cap is copied onto each new
 * month's gtm_credit_periods row; a period with no cap refuses every paid reservation.
 */
export const gtmCreditPolicies = pgTable(
  "gtm_credit_policies",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    provider: varchar("provider", { length: 50 }).notNull(),
    monthlyCap: numeric("monthly_cap", { precision: 20, scale: 4 }),
    /** Optional: what one credit costs, to show spend in money. */
    creditPrice: numeric("credit_price", { precision: 20, scale: 6 }),
    priceCurrency: varchar("price_currency", { length: 3 }),
    updatedBy: uuid("updated_by").references(() => users.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [uniqueIndex("idx_gtm_credit_policies_org_provider").on(table.orgId, table.provider)]
);

/** A standing monthly budget for one spender (a monitor, a run, reveals). */
export const gtmCreditBudgets = pgTable(
  "gtm_credit_budgets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    provider: varchar("provider", { length: 50 }).notNull(),
    scopeType: varchar("scope_type", { length: 20 }).notNull(),
    scopeId: varchar("scope_id", { length: 100 }).notNull(),
    name: varchar("name", { length: 255 }),
    monthlyBudget: numeric("monthly_budget", { precision: 20, scale: 4 }).notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_gtm_credit_budgets_scope").on(table.orgId, table.provider, table.scopeType, table.scopeId),
  ]
);

/** One budget's usage in one UTC calendar month; the row a reservation locks. */
export const gtmCreditBudgetPeriods = pgTable(
  "gtm_credit_budget_periods",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    budgetId: uuid("budget_id")
      .notNull()
      .references(() => gtmCreditBudgets.id, { onDelete: "cascade" }),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    used: numeric("used", { precision: 20, scale: 4 }).notNull().default("0"),
    alerted80At: timestamp("alerted_80_at"),
    alerted100At: timestamp("alerted_100_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_gtm_credit_budget_periods_unique").on(table.budgetId, table.periodStart),
    index("idx_gtm_credit_budget_periods_org").on(table.orgId),
  ]
);

// ─── Plays and their runs ────────────────────────────────────────

export const gtmPlays = pgTable(
  "gtm_plays",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    name: varchar("name", { length: 255 }).notNull(),
    description: text("description"),
    provider: varchar("provider", { length: 50 }).notNull().default("apollo"),
    config: jsonb("config").notNull(),
    /** Hash of config, so a run can say whether the play has changed since it ran. */
    configHash: varchar("config_hash", { length: 64 }),
    /** Seeds a lookalike play from "companies matching X" over the HubSpot mirror. */
    seedRecipeId: uuid("seed_recipe_id").references(() => recipes.id),
    /** Shown on the confirm dialog and carried as a column in the exported CSV. */
    lawfulBasisNote: text("lawful_basis_note"),
    scheduleEnabled: boolean("schedule_enabled").notNull().default(false),
    scheduleCron: varchar("schedule_cron", { length: 100 }),
    scheduleTimezone: varchar("schedule_timezone", { length: 64 }),
    lastRunAt: timestamp("last_run_at"),
    lastRunStatus: varchar("last_run_status", { length: 30 }),
    nextRunAt: timestamp("next_run_at"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index("idx_gtm_plays_org").on(table.orgId),
    // Partial, mirroring idx_reports_scheduled: the sweep only ever reads enabled rows.
    index("idx_gtm_plays_scheduled").on(table.nextRunAt).where(sql`${table.scheduleEnabled}`),
  ]
);

/**
 * One execution of a play.
 *
 * The status column is the free/paid boundary made explicit. A run in `discovering` has spent
 * nothing and cannot: suppression against the HubSpot mirror happens there, before any paid
 * call. Only a human moving it past `awaiting_enrichment` authorizes spend, and only on the
 * rows they accepted.
 */
export const gtmPlayRuns = pgTable(
  "gtm_play_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    playId: uuid("play_id")
      .notNull()
      .references(() => gtmPlays.id),
    runNumber: integer("run_number").notNull(),
    /** discovering | awaiting_enrichment | enriching | ready_for_review | complete | failed */
    status: varchar("status", { length: 30 }).notNull().default("discovering"),
    /** Immutable: the play can be edited afterwards and the run must still explain itself. */
    configSnapshot: jsonb("config_snapshot").notNull(),
    matcherVersion: varchar("matcher_version", { length: 20 }),
    /** How fresh the mirror was when suppression ran. An honest caveat, not decoration. */
    dataSyncedAt: timestamp("data_synced_at"),
    estimatedCredits: numeric("estimated_credits", { precision: 20, scale: 4 }),
    estimateVerified: boolean("estimate_verified"),
    confirmedCredits: numeric("confirmed_credits", { precision: 20, scale: 4 }),
    confirmedBy: uuid("confirmed_by").references(() => users.id),
    confirmedAt: timestamp("confirmed_at"),
    actualCredits: numeric("actual_credits", { precision: 20, scale: 4 }),
    /** Per-disposition tallies for the run page, including the reasons that removed nothing. */
    counts: jsonb("counts"),
    /** Resumption point: a 100-account run will not finish inside the cron route's 300s. */
    cursor: jsonb("cursor"),
    errorMessage: text("error_message"),
    startedAt: timestamp("started_at").notNull().defaultNow(),
    completedAt: timestamp("completed_at"),
  },
  (table) => [
    uniqueIndex("idx_gtm_play_runs_play_number").on(table.playId, table.runNumber),
    index("idx_gtm_play_runs_org_status").on(table.orgId, table.status),
    index("idx_gtm_play_runs_play").on(table.playId),
  ]
);

// ─── Accounts ────────────────────────────────────────────────────

/**
 * An external company, keyed by `entity_key` from src/lib/gtm/matching/normalize.ts.
 *
 * Keying on a provider id would make the same company from two providers two permanent rows.
 * Keying on a raw domain would merge every organization that shares a host (a free-mail or
 * shared-hosting domain, a parent group's mail service).
 */
export const gtmAccounts = pgTable(
  "gtm_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    entityKey: varchar("entity_key", { length: 500 }).notNull(),
    name: varchar("name", { length: 500 }),
    domain: varchar("domain", { length: 255 }),
    website: text("website"),
    country: varchar("country", { length: 100 }),
    countryCode: varchar("country_code", { length: 10 }),
    region: varchar("region", { length: 100 }),
    city: varchar("city", { length: 100 }),
    industry: varchar("industry", { length: 255 }),
    employeeCount: integer("employee_count"),
    employeeRange: varchar("employee_range", { length: 50 }),
    annualRevenue: numeric("annual_revenue", { precision: 20, scale: 4 }),
    foundedYear: integer("founded_year"),
    linkedinUrl: text("linkedin_url"),
    /** { "apollo": "5e66…" }, merged with the `||` pattern the sync engine already uses. */
    providerIds: jsonb("provider_ids").notNull().default({}),
    firstSeenAt: timestamp("first_seen_at").notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_gtm_accounts_org_entity").on(table.orgId, table.entityKey),
    index("idx_gtm_accounts_org_domain").on(table.orgId, table.domain),
  ]
);

/**
 * The current best match between an external account and a HubSpot company, with the commercial
 * state denormalised so suppression is one read rather than a join per account.
 *
 * A cache, not truth. The mirror re-syncs and companies get deleted in HubSpot; what a run
 * actually decided is frozen on gtm_run_accounts, never here.
 */
export const gtmAccountMatches = pgTable(
  "gtm_account_matches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    accountId: uuid("account_id")
      .notNull()
      .references(() => gtmAccounts.id),
    /** matched | no_match | ambiguous | review_required */
    matchStatus: varchar("match_status", { length: 20 }).notNull(),
    hubspotCompanyId: varchar("hubspot_company_id", { length: 50 }),
    matchMethod: varchar("match_method", { length: 40 }),
    confidence: varchar("confidence", { length: 10 }),
    /** What an ambiguous match could not choose between. A human needs to see these. */
    candidateIds: jsonb("candidate_ids"),
    matcherVersion: varchar("matcher_version", { length: 20 }).notNull(),
    isCustomer: boolean("is_customer").notNull().default(false),
    hasOpenDeal: boolean("has_open_deal").notNull().default(false),
    openDealIds: jsonb("open_deal_ids"),
    lifecycleStage: varchar("lifecycle_stage", { length: 50 }),
    lastClosedLostAt: timestamp("last_closed_lost_at", { withTimezone: true }),
    ownerHubspotId: varchar("owner_hubspot_id", { length: 50 }),
    matchedAt: timestamp("matched_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_gtm_account_matches_account").on(table.accountId),
    index("idx_gtm_account_matches_org_company").on(table.orgId, table.hubspotCompanyId),
  ]
);

/**
 * What a run produced for one account: its disposition, the reason, and frozen evidence.
 *
 * This IS the suppression record — there is no separate table for it. The evidence is frozen
 * because everything it refers to moves: the mirror re-syncs, companies are deleted in HubSpot,
 * and the matcher gets rewritten. A run has to be able to explain itself a year later anyway.
 */
export const gtmRunAccounts = pgTable(
  "gtm_run_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    runId: uuid("run_id")
      .notNull()
      .references(() => gtmPlayRuns.id),
    accountId: uuid("account_id")
      .notNull()
      .references(() => gtmAccounts.id),
    /** included | suppressed | review */
    decision: varchar("decision", { length: 20 }).notNull(),
    suppressionReason: varchar("suppression_reason", { length: 40 }),
    suppressionEvidence: jsonb("suppression_evidence").notNull(),
    /** accepted | rejected | held, or null while untouched. Only accepted rows may be enriched. */
    humanDecision: varchar("human_decision", { length: 20 }),
    decidedBy: uuid("decided_by").references(() => users.id),
    decidedAt: timestamp("decided_at"),
    fitScore: numeric("fit_score", { precision: 9, scale: 4 }),
    /** The additive score's terms. Always shown, because a bare number persuades nobody. */
    fitTerms: jsonb("fit_terms"),
    /** True when this account was not on the previous run of the same play. */
    isNewSinceLastRun: boolean("is_new_since_last_run").notNull().default(false),
    enrichedAt: timestamp("enriched_at"),
    creditsSpent: numeric("credits_spent", { precision: 20, scale: 4 }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_gtm_run_accounts_run_account").on(table.runId, table.accountId),
    index("idx_gtm_run_accounts_run_decision").on(table.runId, table.decision),
    index("idx_gtm_run_accounts_org").on(table.orgId),
  ]
);

// ─── People ──────────────────────────────────────────────────────

/**
 * A person at an external account — and the table with the compliance weight on it.
 *
 * This holds data about people who have never heard of the organization using it, which makes
 * that organization an independent controller of it. Apollo is an independent controller too
 * under its own DPA, so it provides no cover. CNIL fined Kaspr €240,000 in December 2024 for
 * precisely this collection pattern, on complaints from people canvassed by Kaspr's customers.
 *
 * Hence `expires_at` and the policy it enforces: people in the UK, the EEA and Switzerland are
 * fetched on demand, shown, written straight into the export and NEVER persisted here, so no
 * Article 14 clock runs inside this app. Everywhere else they persist with a TTL. Review
 * the bucket list against the privacy law of every market you prospect in.
 *
 * The purge that acts on expires_at lives in src/lib/gtm/people-purge.ts.
 */
export const gtmPeople = pgTable(
  "gtm_people",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    accountId: uuid("account_id")
      .notNull()
      .references(() => gtmAccounts.id),
    /** Stable identity from normalize.ts, so one person from two providers is one row. */
    personKey: varchar("person_key", { length: 500 }).notNull(),
    firstName: varchar("first_name", { length: 150 }),
    lastName: varchar("last_name", { length: 150 }),
    fullName: varchar("full_name", { length: 300 }),
    title: varchar("title", { length: 300 }),
    seniority: varchar("seniority", { length: 50 }),
    department: varchar("department", { length: 100 }),
    email: varchar("email", { length: 320 }),
    /** verified | guessed | unavailable | not_revealed */
    emailStatus: varchar("email_status", { length: 20 }),
    linkedinUrl: text("linkedin_url"),
    countryCode: varchar("country_code", { length: 10 }),
    /** False for the UK, the EEA and Switzerland: those are never written here at all. */
    storageAllowed: boolean("storage_allowed").notNull().default(true),
    /** Which rule decided that, recorded so a deletion request can be answered. */
    residencyBasis: varchar("residency_basis", { length: 50 }),
    providerIds: jsonb("provider_ids").notNull().default({}),
    /** The TTL. A row past this is purged, not merely hidden. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    firstSeenAt: timestamp("first_seen_at").notNull().defaultNow(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_gtm_people_org_key").on(table.orgId, table.personKey),
    index("idx_gtm_people_account").on(table.accountId),
    index("idx_gtm_people_expires").on(table.expiresAt),
  ]
);

/**
 * This organization's own do-not-contact register. Never overridable by a play.
 *
 * It stores a hash rather than the address, for two reasons. A suppression list is the one
 * place holding contact details of people who explicitly asked not to be contacted, which is
 * the worst possible thing to keep in the clear; and a hash survives the deletion of the record
 * it came from, which an address stored by reference would not.
 *
 * It must be ours. Apollo's own opt-outs never reach copies already exported, so a saved,
 * re-runnable play would quietly stop surfacing someone who opted out while the exported copy
 * carried on being used.
 */
export const gtmSuppressionList = pgTable(
  "gtm_suppression_list",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    /** email | domain | person_key | entity_key */
    scope: varchar("scope", { length: 20 }).notNull(),
    /** SHA-256 of the normalized value. The value itself is deliberately not stored. */
    valueHash: varchar("value_hash", { length: 64 }).notNull(),
    /** A human-readable hint such as "@example.com" — never the full address. */
    hint: varchar("hint", { length: 100 }),
    reason: varchar("reason", { length: 100 }),
    addedBy: uuid("added_by").references(() => users.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_gtm_suppression_org_scope_hash").on(table.orgId, table.scope, table.valueHash),
    index("idx_gtm_suppression_org").on(table.orgId),
  ]
);

// ─── Lists ──────────────────────────────────

/** A saved list of accounts or people that monitors attach to. */
export const gtmLists = pgTable(
  "gtm_lists",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    /** account | person */
    kind: varchar("kind", { length: 20 }).notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    description: text("description"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [index("idx_gtm_lists_org").on(table.orgId)]
);

/**
 * One account or person on a list. People are stored only as references to HubSpot contacts:
 * no contact details are copied here, they are read from the mirror.
 */
export const gtmListMembers = pgTable(
  "gtm_list_members",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    listId: uuid("list_id")
      .notNull()
      .references(() => gtmLists.id, { onDelete: "cascade" }),
    /** Dedupe key: the account entity key, or `contact:<hubspot id>` for a person. */
    memberKey: varchar("member_key", { length: 500 }).notNull(),
    hubspotCompanyId: varchar("hubspot_company_id", { length: 50 }),
    hubspotContactId: varchar("hubspot_contact_id", { length: 50 }),
    /** Accounts only: as entered or discovered, for members not (yet) in HubSpot. */
    name: varchar("name", { length: 500 }),
    domain: varchar("domain", { length: 255 }),
    countryCode: varchar("country_code", { length: 10 }),
    /** hubspot | csv | manual | run */
    source: varchar("source", { length: 20 }).notNull(),
    /** Other names this account is known by (e.g. "Acme" for "Acme Corporation"); reserved for matching external sources. */
    aliases: jsonb("aliases").notNull().default([]),
    addedBy: uuid("added_by").references(() => users.id),
    addedAt: timestamp("added_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_gtm_list_members_list_key").on(table.listId, table.memberKey),
    index("idx_gtm_list_members_org").on(table.orgId),
  ]
);

/**
 * An item from an external source whose organization name only resembles a list member: held for
 * a person to confirm (creates the signal and saves the alias) or reject (never offered again for
 * that member and that text). No built-in monitor writes here today; the table is kept so a
 * name-matched source can be added without a migration.
 */
export const gtmMonitorCandidates = pgTable(
  "gtm_monitor_candidates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    monitorId: uuid("monitor_id")
      .notNull()
      .references(() => gtmMonitors.id, { onDelete: "cascade" }),
    memberKey: varchar("member_key", { length: 500 }).notNull(),
    /** The source's item id, namespaced by source, e.g. "news:12345". */
    itemKey: varchar("item_key", { length: 200 }).notNull(),
    /** The organization text as the source wrote it, and its normalized form for "never again". */
    matchedText: text("matched_text").notNull(),
    matchedNormalized: text("matched_normalized").notNull(),
    confidence: numeric("confidence", { precision: 4, scale: 2 }).notNull(),
    /** The signal to create on confirm; null when confirming only records a baseline. */
    signalDraft: jsonb("signal_draft"),
    /** open | confirmed | rejected */
    status: varchar("status", { length: 20 }).notNull().default("open"),
    decidedBy: uuid("decided_by").references(() => users.id),
    decidedAt: timestamp("decided_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_gtm_monitor_candidates_item").on(table.monitorId, table.memberKey, table.itemKey),
    index("idx_gtm_monitor_candidates_open").on(table.orgId, table.monitorId, table.status),
  ]
);

// ─── Monitors and signals ─────────

/**
 * A scheduled watch over a list. `new_people` (account lists) is free: Apollo people search.
 * `job_changes` (people lists) is paid: one person match per member per check, spent through the
 * credit ledger under the monitor's own budget (gtm_credit_budgets scope "monitor").
 */
export const gtmMonitors = pgTable(
  "gtm_monitors",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    listId: uuid("list_id")
      .notNull()
      .references(() => gtmLists.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 255 }).notNull(),
    /** new_people | job_changes */
    kind: varchar("kind", { length: 30 }).notNull(),
    /** { titles?: string[] } */
    config: jsonb("config").notNull().default({}),
    /** weekly | monthly */
    cadence: varchar("cadence", { length: 20 }).notNull(),
    enabled: boolean("enabled").notNull().default(true),
    /** idle | running | paused_budget | waiting_source | failed */
    status: varchar("status", { length: 30 }).notNull().default("idle"),
    statusReason: text("status_reason"),
    /** The member_key the in-flight check has processed through; null when no check is in flight. */
    cursor: varchar("cursor", { length: 500 }),
    currentCheckId: uuid("current_check_id"),
    lastCheckAt: timestamp("last_check_at"),
    nextCheckAt: timestamp("next_check_at"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [index("idx_gtm_monitors_org").on(table.orgId), index("idx_gtm_monitors_due").on(table.enabled, table.nextCheckAt)]
);

/** The last observed state per monitored member; only differences from it become signals. */
export const gtmMonitorSnapshots = pgTable(
  "gtm_monitor_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    monitorId: uuid("monitor_id")
      .notNull()
      .references(() => gtmMonitors.id, { onDelete: "cascade" }),
    memberKey: varchar("member_key", { length: 500 }).notNull(),
    state: jsonb("state").notNull(),
    observedAt: timestamp("observed_at").notNull().defaultNow(),
  },
  (table) => [uniqueIndex("idx_gtm_monitor_snapshots_member").on(table.monitorId, table.memberKey)]
);

/** One check of one monitor, which may span several cron ticks. */
export const gtmMonitorChecks = pgTable(
  "gtm_monitor_checks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    monitorId: uuid("monitor_id")
      .notNull()
      .references(() => gtmMonitors.id, { onDelete: "cascade" }),
    /** running | completed | failed | stopped_budget */
    status: varchar("status", { length: 20 }).notNull().default("running"),
    membersChecked: integer("members_checked").notNull().default(0),
    signals: integer("signals").notNull().default(0),
    credits: numeric("credits", { precision: 20, scale: 4 }).notNull().default("0"),
    baseline: boolean("baseline").notNull().default(false),
    error: text("error"),
    startedAt: timestamp("started_at").notNull().defaultNow(),
    finishedAt: timestamp("finished_at"),
  },
  (table) => [index("idx_gtm_monitor_checks_monitor").on(table.monitorId, table.startedAt)]
);

/**
 * A prospect signal produced by a monitor. Personal details are stored only for HubSpot
 * contacts or people Apollo places outside the UK, EEA and Switzerland.
 */
export const gtmSignals = pgTable(
  "gtm_signals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    monitorId: uuid("monitor_id").references(() => gtmMonitors.id, { onDelete: "set null" }),
    listId: uuid("list_id").references(() => gtmLists.id, { onDelete: "set null" }),
    checkId: uuid("check_id"),
    /** new_target_person | new_target_people_count | person_moved | title_changed */
    type: varchar("type", { length: 40 }).notNull(),
    memberKey: varchar("member_key", { length: 500 }),
    hubspotContactId: varchar("hubspot_contact_id", { length: 50 }),
    hubspotCompanyId: varchar("hubspot_company_id", { length: 50 }),
    /** What the signal is about, e.g. { personName, title, from: {...}, to: {...}, accountName }. */
    subject: jsonb("subject").notNull(),
    /** How it was detected: provider, observed values, dates, match evidence. */
    evidence: jsonb("evidence").notNull().default({}),
    credits: numeric("credits", { precision: 20, scale: 4 }).notNull().default("0"),
    /** new | actioned | dismissed */
    status: varchar("status", { length: 20 }).notNull().default("new"),
    dismissReason: text("dismiss_reason"),
    actedBy: uuid("acted_by").references(() => users.id),
    actedAt: timestamp("acted_at"),
    /** The HubSpot owner the signal is routed to; null when unassigned. */
    assignedOwnerId: varchar("assigned_owner_id", { length: 50 }),
    /** deal_owner | contact_owner | company_owner | pool | unassigned */
    assignmentReason: varchar("assignment_reason", { length: 20 }),
    /** Why it did not go to its record's owner, e.g. "Owner no longer active in HubSpot". */
    assignmentNote: text("assignment_note"),
    dueAt: timestamp("due_at"),
    /** Claimed before the assignment email is sent, so it goes once. */
    assignmentNotifiedAt: timestamp("assignment_notified_at"),
    /** Claimed when the signal passes due_at while still new; marks it overdue and sends one email. */
    overdueNotifiedAt: timestamp("overdue_notified_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("idx_gtm_signals_org_created").on(table.orgId, table.createdAt),
    index("idx_gtm_signals_monitor").on(table.monitorId),
    index("idx_gtm_signals_org_owner").on(table.orgId, table.assignedOwnerId, table.status),
    index("idx_gtm_signals_due").on(table.status, table.dueAt),
  ]
);

/** Per-org signal routing: deadline overrides, timezone, round-robin pool, email opt-outs. */
export const gtmRoutingSettings = pgTable("gtm_routing_settings", {
  orgId: uuid("org_id")
    .primaryKey()
    .references(() => organizations.id),
  timezone: varchar("timezone", { length: 64 }).notNull().default("UTC"),
  /** { [deadlineKey]: business days } — only overrides; defaults live in routing.ts. */
  deadlineDays: jsonb("deadline_days").notNull().default({}),
  poolOwnerIds: jsonb("pool_owner_ids").notNull().default([]),
  emailOffOwnerIds: jsonb("email_off_owner_ids").notNull().default([]),
  /** Next round-robin position in pool_owner_ids. */
  rotationCursor: integer("rotation_cursor").notNull().default(0),
  updatedBy: uuid("updated_by").references(() => users.id),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
