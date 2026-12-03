/**
 * Per-org Quoting default content.
 *
 * Idempotent: rows are keyed by (org_id, section_key) / (org_id, name) and existing rows are
 * never overwritten, so an admin's edits survive a module re-enable. A transaction-scoped
 * advisory lock serializes concurrent enables of the same org.
 */
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { organizations } from "@/lib/db/schema";
import {
  quotingSections,
  quotingSettings,
  quotingTemplateSections,
  quotingTemplates,
  quotingVariables,
} from "@/lib/db/quoting-schema";
import seedSections from "./defaults/seed-sections.json";
import seedVariables from "./defaults/seed-variables.json";

const COLUMN_KEYS = ["name", "sku", "quantity", "term", "unitPrice", "recurringBillingPeriod", "annualPrice", "lineTotal", "termTotal"];
const ENABLED_COLUMNS = new Set(["name", "sku", "quantity", "term", "annualPrice", "termTotal"]);
const HEADER_KEYS = ["validUntil", "quoteDate", "contractTerm", "currency", "preparedFor", "repName"];
const ENABLED_HEADERS = new Set(["quoteDate", "contractTerm", "validUntil", "currency", "preparedFor"]);

export const DEFAULT_TEMPLATE = {
  name: "Standard SaaS quote",
  description:
    "Default template for standard subscription quotes: term, payment, and the summary terms a SaaS order form usually carries.",
  columnConfig: {
    columns: COLUMN_KEYS.map((key) => ({ key, enabled: ENABLED_COLUMNS.has(key) })),
    showTotalRow: true,
    totalLabel: "Total",
    totalsDisplay: "contract",
  },
  headerConfig: HEADER_KEYS.map((key) => ({ key, enabled: ENABLED_HEADERS.has(key) })),
  styleConfig: { preset: "signal", accent: "#2563eb", font: "sans", showLogo: true, compact: false },
  sections: [
    { sectionKey: "quote-validity" },
    { sectionKey: "contract-term" },
    { sectionKey: "payment-invoicing" },
    { sectionKey: "taxes" },
    { sectionKey: "support-sla-summary" },
    { sectionKey: "confidentiality-summary" },
    { sectionKey: "warranty-liability-summary" },
    { sectionKey: "ip-ownership" },
    { sectionKey: "data-protection" },
    { sectionKey: "termination" },
    { sectionKey: "acceptance-signature", mandatory: true },
    { sectionKey: "seller-contact", defaultOn: true },
  ] as { sectionKey: string; mandatory?: boolean; defaultOn?: boolean }[],
};

/**
 * Earlier seed bodies of built-in sections. A row whose body is still exactly one of
 * these was never edited by an admin, so re-running the seed moves it to the current seed body.
 */
const SUPERSEDED_SECTION_BODIES: Record<string, string[]> = {
  // The invoicing frequency follows the quote's lines ({{billing_frequency}}).
  "payment-invoicing": [
    "<p>Subscription fees are invoiced annually in advance in {{currency}}; one-time fees are invoiced on the order date unless stated otherwise. Invoices are payable within {{payment_terms_days}} days of the invoice date. Overdue amounts may accrue interest at the lesser of 1.5% per month or the maximum rate permitted by law. Billing questions: {{billing_email}}.</p>",
  ],
  "contract-term": [
    "<p>This agreement is effective from {{term_start}} to {{term_end}} ({{term_months}} months). Unless either party gives written notice of non-renewal at least {{renewal_notice_days}} days before the end of the then-current term, the subscription renews for successive twelve-month terms at then-current pricing.</p>",
  ],
};

/** Seed variables known from the org itself rather than a generic placeholder. */
const ORG_NAME_VARIABLES = new Set(["company_legal_name", "company_short_name"]);

export async function seedQuotingForOrg(orgId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`quoting-seed:${orgId}`}))`);
    const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId));
    const orgName = org?.name.trim() ?? "";

    await tx
      .insert(quotingSections)
      .values(
        seedSections.sections.map((s) => ({
          orgId,
          sectionKey: s.section_id,
          name: s.name,
          body: s.body,
          ruleJson: s.rule_json ?? null,
          sortOrder: s.sort_order,
          defaultOn: s.default_on,
          active: s.active,
          isBuiltin: true,
          notes: s.notes || null,
        }))
      )
      .onConflictDoNothing({ target: [quotingSections.orgId, quotingSections.sectionKey] });

    for (const section of seedSections.sections) {
      for (const previous of SUPERSEDED_SECTION_BODIES[section.section_id] ?? []) {
        await tx
          .update(quotingSections)
          .set({ body: section.body, updatedAt: new Date() })
          .where(
            and(
              eq(quotingSections.orgId, orgId),
              eq(quotingSections.sectionKey, section.section_id),
              eq(quotingSections.isBuiltin, true),
              eq(quotingSections.body, previous)
            )
          );
      }
    }

    await tx
      .insert(quotingVariables)
      .values(
        seedVariables.variables.map((v) => ({
          orgId,
          name: v.name,
          value: orgName && ORG_NAME_VARIABLES.has(v.name) ? orgName : v.value,
          description: v.description || null,
          isBuiltin: true,
        }))
      )
      .onConflictDoNothing({ target: [quotingVariables.orgId, quotingVariables.name] });

    await tx.insert(quotingSettings).values({ orgId }).onConflictDoNothing({ target: quotingSettings.orgId });

    const [existing] = await tx
      .select({ id: quotingTemplates.id })
      .from(quotingTemplates)
      .where(and(eq(quotingTemplates.orgId, orgId), eq(quotingTemplates.name, DEFAULT_TEMPLATE.name)))
      .limit(1);
    if (existing) return;

    const [currentDefault] = await tx
      .select({ id: quotingTemplates.id })
      .from(quotingTemplates)
      .where(and(eq(quotingTemplates.orgId, orgId), eq(quotingTemplates.isDefault, true)))
      .limit(1);

    const [template] = await tx
      .insert(quotingTemplates)
      .values({
        orgId,
        name: DEFAULT_TEMPLATE.name,
        description: DEFAULT_TEMPLATE.description,
        isDefault: !currentDefault,
        isBuiltin: true,
        columnConfig: DEFAULT_TEMPLATE.columnConfig,
        headerConfig: DEFAULT_TEMPLATE.headerConfig,
        styleConfig: DEFAULT_TEMPLATE.styleConfig,
      })
      .returning({ id: quotingTemplates.id });

    await tx.insert(quotingTemplateSections).values(
      DEFAULT_TEMPLATE.sections.map((s, i) => ({
        orgId,
        templateId: template.id,
        sectionKey: s.sectionKey,
        sortOrder: i,
        mandatory: s.mandatory ?? false,
        defaultOn: s.defaultOn ?? null,
      }))
    );
  });
}
