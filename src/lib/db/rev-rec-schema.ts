import {
  pgTable,
  timestamp,
  uuid,
  varchar,
  integer,
  jsonb,
  numeric,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organizations } from "./schema";

/**
 * Revenue Recognition Schedules
 *
 * Each schedule represents a line item from a HubSpot deal
 * that gets recognized evenly across its duration.
 */
export const revRecSchedules = pgTable(
  "rev_rec_schedules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),

    // Source: HubSpot deal + line item
    dealHubspotId: varchar("deal_hubspot_id", { length: 50 }).notNull(),
    dealName: varchar("deal_name", { length: 500 }),
    lineItemHubspotId: varchar("line_item_hubspot_id", { length: 50 }),
    lineItemName: varchar("line_item_name", { length: 500 }),
    owner: varchar("owner", { length: 255 }),
    company: varchar("company", { length: 255 }),

    // Revenue details
    // numeric, not real: single-precision float loses more than 1 cent of
    // precision above ~$16.78M, which broke the leakage tolerance check
    // (rev-rec/leakage/route.ts) for large enterprise contracts.
    totalAmount: numeric("total_amount", { precision: 14, scale: 2 }).notNull(),
    currency: varchar("currency", { length: 10 }).notNull().default("USD"),

    // Recognition period
    startDate: timestamp("start_date").notNull(),
    endDate: timestamp("end_date"), // null if using duration
    durationMonths: integer("duration_months"), // null if using end date
    recognitionMethod: varchar("recognition_method", { length: 30 })
      .notNull()
      .default("straight_line"), // straight_line | front_loaded | back_loaded | custom

    // Computed schedule (array of monthly allocations)
    monthlySchedule: jsonb("monthly_schedule").notNull().default([]),
    // Each entry: { month: "2026-01", amount: 12500.00, recognized: true }

    // Status
    status: varchar("status", { length: 20 }).notNull().default("active"),
    // active | paused | completed | cancelled

    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index("idx_rev_rec_org_deal").on(table.orgId, table.dealHubspotId),
    index("idx_rev_rec_org_status").on(table.orgId, table.status),
    // Matches the ON CONFLICT target in rev-rec/generate/route.ts's upsert
    // line_item_hubspot_id is nullable (deal-level schedules have none), so
    // the natural key needs the same COALESCE expression Postgres requires
    // for ON CONFLICT inference to find this index.
    uniqueIndex("idx_rev_rec_org_deal_li").on(
      table.orgId,
      table.dealHubspotId,
      sql`COALESCE(${table.lineItemHubspotId}, '__DEAL__')`
    ),
  ]
);

/**
 * Period Close / Lock
 *
 * A closed period ("2026-01") blocks the generate route's destructive
 * upsert from rewriting any schedule allocation whose month falls inside
 * it — closing a period is opt-in per org, so an org that never closes a
 * period has an empty table here and regeneration behaves exactly as
 * before this table existed.
 * `period` is a "YYYY-MM" string, matching the
 * `MonthlyAllocation.month` shape the engine already produces.
 */
export const revRecPeriodLocks = pgTable(
  "rev_rec_period_locks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    period: varchar("period", { length: 7 }).notNull(), // "YYYY-MM"
    lockedBy: uuid("locked_by"),
    lockedAt: timestamp("locked_at").notNull().defaultNow(),
  },
  (table) => [
    index("idx_rev_rec_period_locks_org").on(table.orgId),
    uniqueIndex("idx_rev_rec_period_locks_org_period").on(table.orgId, table.period),
  ]
);
