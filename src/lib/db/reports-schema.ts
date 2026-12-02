import {
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
  jsonb,
  boolean,
  integer,
} from "drizzle-orm/pg-core";
import { organizations, users, recipes } from "./schema";

/**
 * Saved Reports table.
 *
 * A report is a snapshot configuration that can be re-run on demand.
 * It captures the data source (recipe or pre-built), column config,
 * sort/filter state, and display preferences.
 */
export const reports = pgTable("reports", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),

  // Data source: either a recipe ID or a pre-built report key
  sourceType: varchar("source_type", { length: 20 }).notNull(), // "recipe" | "pre_built"
  recipeId: uuid("recipe_id").references(() => recipes.id),
  preBuiltKey: varchar("pre_built_key", { length: 100 }),

  // Display configuration
  columns: jsonb("columns").notNull().default([]), // column visibility, order, widths
  sortConfig: jsonb("sort_config"), // { field, direction }[]
  filterConfig: jsonb("filter_config"), // saved filter state
  chartConfig: jsonb("chart_config"), // optional chart visualization config
  displayMode: varchar("display_mode", { length: 20 }).notNull().default("table"), // table | chart | both

  // Scheduling: ability to auto-run and email
  scheduleEnabled: boolean("schedule_enabled").notNull().default(false),
  scheduleCron: varchar("schedule_cron", { length: 100 }),
  scheduleRecipients: jsonb("schedule_recipients").default([]), // email addresses
  lastScheduleRunAt: timestamp("last_schedule_run_at"),
  lastScheduleStatus: varchar("last_schedule_status", { length: 20 }),
  lastScheduleError: text("last_schedule_error"),

  // Metadata
  isFavorite: boolean("is_favorite").notNull().default(false),
  lastRunAt: timestamp("last_run_at"),
  lastRunRowCount: integer("last_run_row_count"),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/**
 * Report snapshots: cached results from previous runs.
 */
export const reportSnapshots = pgTable("report_snapshots", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  reportId: uuid("report_id")
    .notNull()
    .references(() => reports.id, { onDelete: "cascade" }),
  data: jsonb("data").notNull(),
  rowCount: integer("row_count").notNull(),
  executedAt: timestamp("executed_at").notNull().defaultNow(),
  durationMs: integer("duration_ms"),
});
