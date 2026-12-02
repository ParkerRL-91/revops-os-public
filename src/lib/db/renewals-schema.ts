import {
  pgTable,
  timestamp,
  uuid,
  varchar,
  integer,
  jsonb,
  uniqueIndex,
  index,
  text,
} from "drizzle-orm/pg-core";
import { organizations } from "./schema";

/**
 * Deal Renewal Tracking Table
 *
 * Each row records one renewal creation attempt for a deal.
 * renewal_number is 1-based: first renewal = 1, second = 2, etc.
 * Unique constraint on (org_id, original_deal_hubspot_id, renewal_number)
 * prevents duplicate renewals.
 */
export const dealRenewals = pgTable(
  "deal_renewals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),

    // Source deal
    originalDealHubspotId: varchar("original_deal_hubspot_id", { length: 50 }).notNull(),

    // Created renewal deal (null until creation succeeds)
    renewalDealHubspotId: varchar("renewal_deal_hubspot_id", { length: 50 }),

    // Which renewal is this? 1 = first renewal, 2 = second, etc.
    renewalNumber: integer("renewal_number").notNull().default(1),

    // Status of the renewal creation
    status: varchar("status", { length: 20 }).notNull().default("pending"),
    // pending | created | failed

    // Full proposal snapshot at time of creation (for audit/debugging)
    proposalSnapshot: jsonb("proposal_snapshot"),

    // Who initiated the renewal
    createdBy: uuid("created_by"),

    // Error message if status=failed
    errorMessage: text("error_message"),

    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_deal_renewals_unique").on(
      table.orgId,
      table.originalDealHubspotId,
      table.renewalNumber
    ),
    index("idx_deal_renewals_org").on(table.orgId),
    index("idx_deal_renewals_original").on(table.orgId, table.originalDealHubspotId),
  ]
);
