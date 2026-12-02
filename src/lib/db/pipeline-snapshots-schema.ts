import {
  pgTable,
  uuid,
  varchar,
  real,
  boolean,
  date,
  index,
  primaryKey,
} from "drizzle-orm/pg-core";
import { organizations } from "./schema";

// ─── Pipeline Snapshots ─────────────────────────────────────────
// Daily snapshots of deal state for historical comparison.
// One row per deal per day. Used by the waterfall API to compute
// movement segments between arbitrary dates.

export const pipelineSnapshots = pgTable(
  "pipeline_snapshots",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    dealId: varchar("deal_id", { length: 100 }).notNull(),
    snapshotDate: date("snapshot_date").notNull(),
    amount: real("amount").default(0),
    stage: varchar("stage", { length: 255 }),
    probability: real("probability"),
    ownerId: varchar("owner_id", { length: 100 }),
    closeDate: date("close_date"),
    pipeline: varchar("pipeline", { length: 255 }),
    forecastCategory: varchar("forecast_category", { length: 100 }),
    isClosed: boolean("is_closed").notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.orgId, table.dealId, table.snapshotDate] }),
    index("idx_pipeline_snapshots_org_date").on(table.orgId, table.snapshotDate),
    index("idx_pipeline_snapshots_org_deal_date").on(
      table.orgId,
      table.dealId,
      table.snapshotDate
    ),
  ]
);
